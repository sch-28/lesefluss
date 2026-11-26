import { describe, expect, it, vi } from "vitest";
import { type LaunchRouteDeps, resolveLaunchRoute } from "./launch-route";

const AUTO_OPEN = { onboardingCompleted: true, autoOpenLastBook: true };

function deps(overrides: Partial<LaunchRouteDeps> = {}): LaunchRouteDeps {
	return {
		getLastReadBookId: vi.fn(async () => "b1"),
		launchHasIntent: vi.fn(async () => false),
		offerInstallGuide: vi.fn(() => false),
		rendererRestartBookId: vi.fn(async () => null),
		bookExists: vi.fn(async () => true),
		...overrides,
	};
}

describe("resolveLaunchRoute", () => {
	it("sends unfinished onboarding to onboarding, even with auto-open on", async () => {
		const d = deps();
		const route = await resolveLaunchRoute({ ...AUTO_OPEN, onboardingCompleted: false }, d);
		expect(route).toEqual({ to: "/onboarding" });
		expect(d.getLastReadBookId).not.toHaveBeenCalled();
	});

	it("opens the library when auto-open is off", async () => {
		const d = deps();
		const route = await resolveLaunchRoute({ ...AUTO_OPEN, autoOpenLastBook: false }, d);
		expect(route).toEqual({ to: "/tabs/library" });
		expect(d.getLastReadBookId).not.toHaveBeenCalled();
	});

	it("opens the last-read book when auto-open is on", async () => {
		expect(await resolveLaunchRoute(AUTO_OPEN, deps())).toEqual({
			to: "/tabs/reader/$id",
			bookId: "b1",
		});
	});

	it("leaves the first screen to a launch intent (deep link, auth callback, share)", async () => {
		const d = deps({ launchHasIntent: async () => true });
		expect(await resolveLaunchRoute(AUTO_OPEN, d)).toEqual({ to: "/tabs/library" });
		expect(d.getLastReadBookId).not.toHaveBeenCalled();
	});

	it("falls back to the library when nothing was read yet or a lookup fails", async () => {
		const failing = () => Promise.reject(new Error("db closed"));
		for (const d of [
			deps({ getLastReadBookId: async () => null }),
			deps({ getLastReadBookId: failing }),
		]) {
			expect(await resolveLaunchRoute(AUTO_OPEN, d)).toEqual({ to: "/tabs/library" });
		}
		expect(await resolveLaunchRoute(AUTO_OPEN, deps({ launchHasIntent: failing }))).toEqual({
			to: "/tabs/reader/$id",
			bookId: "b1",
		});
	});

	it("shows the Add to Home Screen guide after onboarding, before the library or the last book", async () => {
		const d = deps({ offerInstallGuide: () => true });
		expect(await resolveLaunchRoute(AUTO_OPEN, d)).toEqual({ to: "/install" });
		expect(d.getLastReadBookId).not.toHaveBeenCalled();
		expect(await resolveLaunchRoute({ ...AUTO_OPEN, onboardingCompleted: false }, d)).toEqual({
			to: "/onboarding",
		});
	});

	describe("after a renderer death restarted the app", () => {
		const restarted = (id: string | null) => ({ rendererRestartBookId: async () => id });

		it("reopens the book the reader showed, even with auto-open off", async () => {
			for (const autoOpenLastBook of [true, false]) {
				expect(
					await resolveLaunchRoute({ ...AUTO_OPEN, autoOpenLastBook }, deps(restarted("b2"))),
				).toEqual({ to: "/tabs/reader/$id", bookId: "b2" });
			}
		});

		it("keeps the normal launch when no book was open", async () => {
			expect(await resolveLaunchRoute(AUTO_OPEN, deps(restarted(null)))).toEqual({
				to: "/tabs/reader/$id",
				bookId: "b1",
			});
			expect(
				await resolveLaunchRoute({ ...AUTO_OPEN, autoOpenLastBook: false }, deps(restarted(null))),
			).toEqual({ to: "/tabs/library" });
		});

		it("does not open a book deleted since, nor one whose lookup fails", async () => {
			const off = { ...AUTO_OPEN, autoOpenLastBook: false };
			for (const bookExists of [async () => false, () => Promise.reject(new Error("db"))]) {
				expect(await resolveLaunchRoute(off, deps({ ...restarted("b2"), bookExists }))).toEqual({
					to: "/tabs/library",
				});
			}
			expect(
				await resolveLaunchRoute(
					AUTO_OPEN,
					deps({ ...restarted("b2"), bookExists: async () => false }),
				),
			).toEqual({ to: "/tabs/reader/$id", bookId: "b1" });
		});

		it("leaves a launch intent and unfinished onboarding in charge", async () => {
			const d = deps({ ...restarted("b2"), launchHasIntent: async () => true });
			expect(await resolveLaunchRoute(AUTO_OPEN, d)).toEqual({ to: "/tabs/library" });
			expect(
				await resolveLaunchRoute(
					{ ...AUTO_OPEN, onboardingCompleted: false },
					deps(restarted("b2")),
				),
			).toEqual({ to: "/onboarding" });
		});

		it("falls back to the normal launch when the native flag cannot be read", async () => {
			const d = deps({ rendererRestartBookId: () => Promise.reject(new Error("no plugin")) });
			expect(await resolveLaunchRoute(AUTO_OPEN, d)).toEqual({
				to: "/tabs/reader/$id",
				bookId: "b1",
			});
		});
	});
});
