import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopUpdater } from "../desktop";

const prompts = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const toasts = vi.hoisted(() => ({
	loading: vi.fn(),
	error: vi.fn(),
	dismiss: vi.fn(),
}));

vi.mock("@/components/prompt-toast", () => ({
	showPromptToast: (opts: Record<string, unknown>) => prompts.push(opts),
}));
vi.mock("@/components/toast", () => ({ toast: toasts }));

import { checkDesktopUpdate } from "./desktop";

type Prompt = {
	title: string;
	body: string;
	primaryLabel: string;
	onPrimary: () => void;
	onSecondary: () => void;
};

function lastPrompt(): Prompt {
	return prompts.at(-1) as unknown as Prompt;
}

function makeUpdater(overrides: Partial<DesktopUpdater> = {}): DesktopUpdater {
	return {
		check: vi.fn(async () => ({ version: "3.2.0", action: "install" as const })),
		download: vi.fn(async () => {}),
		install: vi.fn(async () => {}),
		...overrides,
	};
}

async function settle() {
	await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("checkDesktopUpdate", () => {
	beforeEach(() => {
		prompts.length = 0;
		vi.clearAllMocks();
	});

	it("downloads on Update, then restarts into the new version only on Restart", async () => {
		const updater = makeUpdater();
		await checkDesktopUpdate({
			updater,
			openExternal: vi.fn(),
			mutedVersion: null,
			mute: vi.fn(),
		});
		expect(lastPrompt().title).toBe("Update available");
		lastPrompt().onPrimary();
		await settle();
		expect(toasts.loading).toHaveBeenCalledWith("Downloading the update…", {
			id: "desktop-update",
		});
		expect(updater.download).toHaveBeenCalledOnce();
		expect(toasts.dismiss).toHaveBeenCalledWith("desktop-update");
		expect(lastPrompt().title).toBe("Update ready");
		expect(updater.install).not.toHaveBeenCalled();
		lastPrompt().onPrimary();
		expect(updater.install).toHaveBeenCalledOnce();
	});

	it("says nothing was installed when the update could not be verified", async () => {
		const updater = makeUpdater({
			download: vi.fn(async () => {
				throw new Error(
					"Error invoking remote method: E_UPDATE_SIGNATURE: the signature does not match",
				);
			}),
		});
		await checkDesktopUpdate({ updater, openExternal: vi.fn(), mutedVersion: null, mute: vi.fn() });
		lastPrompt().onPrimary();
		await settle();
		expect(toasts.error).toHaveBeenCalledWith(
			"Update failed: it could not be verified, so nothing was installed.",
			{ id: "desktop-update" },
		);
		expect(prompts.map((p) => p.title)).not.toContain("Update ready");
	});

	it("tells a Restart that did not start apart from one refused as unverified", async () => {
		for (const [message, copy] of [
			[
				"Error invoking remote method: E_UPDATE_SIGNATURE: the downloaded file changed after it was verified",
				"Update failed: it could not be verified, so nothing was installed.",
			],
			[
				"Error invoking remote method: update: the install did not start",
				"Update failed: Lesefluss could not restart into the new version. Try again later.",
			],
		]) {
			const updater = makeUpdater({
				install: vi.fn(async () => {
					throw new Error(message);
				}),
			});
			await checkDesktopUpdate({
				updater,
				openExternal: vi.fn(),
				mutedVersion: null,
				mute: vi.fn(),
			});
			lastPrompt().onPrimary();
			await settle();
			expect(lastPrompt().title).toBe("Update ready");
			lastPrompt().onPrimary();
			await settle();
			expect(toasts.error).toHaveBeenLastCalledWith(copy);
		}
	});

	it("tells a failed download apart from a failed check", async () => {
		const updater = makeUpdater({
			download: vi.fn(async () => {
				throw new Error("net::ERR_INTERNET_DISCONNECTED");
			}),
		});
		await checkDesktopUpdate({ updater, openExternal: vi.fn(), mutedVersion: null, mute: vi.fn() });
		lastPrompt().onPrimary();
		await settle();
		expect(toasts.error).toHaveBeenCalledWith(
			"Update failed: the download did not finish. Try again later.",
			{ id: "desktop-update" },
		);
	});

	it("opens the release page for a deb", async () => {
		const openExternal = vi.fn(async () => {});
		const updater = makeUpdater({
			check: vi.fn(async () => ({
				version: "3.2.0",
				action: "download" as const,
				url: "https://github.com/sch-28/lesefluss/releases/tag/v3.2.0",
			})),
		});
		await checkDesktopUpdate({ updater, openExternal, mutedVersion: null, mute: vi.fn() });
		expect(lastPrompt().primaryLabel).toBe("Download");
		lastPrompt().onPrimary();
		expect(openExternal).toHaveBeenCalledWith(
			"https://github.com/sch-28/lesefluss/releases/tag/v3.2.0",
		);
		expect(updater.download).not.toHaveBeenCalled();
	});

	it("hides a version the user hid, and offers the next one again", async () => {
		const mute = vi.fn();
		await checkDesktopUpdate({
			updater: makeUpdater(),
			openExternal: vi.fn(),
			mutedVersion: null,
			mute,
		});
		lastPrompt().onSecondary();
		expect(mute).toHaveBeenCalledWith("3.2.0");

		prompts.length = 0;
		await checkDesktopUpdate({
			updater: makeUpdater(),
			openExternal: vi.fn(),
			mutedVersion: "3.2.0",
			mute,
		});
		expect(prompts).toHaveLength(0);

		await checkDesktopUpdate({
			updater: makeUpdater({
				check: vi.fn(async () => ({ version: "3.3.0", action: "install" as const })),
			}),
			openExternal: vi.fn(),
			mutedVersion: "3.2.0",
			mute,
		});
		expect(prompts).toHaveLength(1);
	});

	it("shows nothing when there is no update", async () => {
		await checkDesktopUpdate({
			updater: makeUpdater({ check: vi.fn(async () => null) }),
			openExternal: vi.fn(),
			mutedVersion: null,
			mute: vi.fn(),
		});
		expect(prompts).toHaveLength(0);
	});
});
