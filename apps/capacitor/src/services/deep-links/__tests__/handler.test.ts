import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: store.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			store.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			store.delete(key);
		}),
	},
}));
vi.mock("@capacitor/app", () => ({ App: { addListener: vi.fn(), getLaunchUrl: vi.fn() } }));
vi.mock("@capacitor/browser", () => ({ Browser: { open: vi.fn() } }));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => true } }));
vi.mock("../../db/queries", () => ({ queries: { getSettings: vi.fn() } }));
vi.mock("../../sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));

import type { AnyRouter } from "@tanstack/react-router";
import { takePendingPairCode } from "../../pairing/pending-code";
import { takePendingLink } from "../pending-link";
import { createDeepLinkHandler } from "../use-deep-links";

const TOKEN = "Ab3dEf7hIj9kLmNoPqRsTuVwXyZ0123456789_-abcd";
const INVITE = `https://lesefluss.app/invite/${TOKEN}`;

function setup(options: { onboardingCompleted?: boolean } = {}) {
	const navigate = vi.fn();
	const openInBrowser = vi.fn(async () => {});
	const notify = vi.fn();
	let clock = 10_000;
	const handle = createDeepLinkHandler({
		router: { navigate, history: { canGoBack: () => true } } as unknown as AnyRouter,
		isOnboardingCompleted: async () => options.onboardingCompleted ?? true,
		openInBrowser,
		notify,
		now: () => clock,
	});
	return { handle, navigate, openInBrowser, notify, advance: (ms: number) => (clock += ms) };
}

describe("deep link handler", () => {
	beforeEach(() => {
		store.clear();
		vi.spyOn(window.history, "length", "get").mockReturnValue(5);
	});

	it("navigates to the invite screen for a valid link", async () => {
		const { handle, navigate } = setup();
		await handle(INVITE);
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/social/invite/$token",
			params: { token: TOKEN },
		});
	});

	it("ignores the auth callback scheme and foreign URLs", async () => {
		const { handle, navigate, openInBrowser } = setup();
		await handle("lesefluss://auth-callback?state=x&token=y");
		await handle(`https://evil.example/invite/${TOKEN}`);
		await handle("https://lesefluss.app/app/tabs/library");
		expect(navigate).not.toHaveBeenCalled();
		expect(openInBrowser).not.toHaveBeenCalled();
	});

	it("opens an unknown claimed path in the browser instead of looping", async () => {
		const { handle, navigate, openInBrowser } = setup();
		await handle("https://lesefluss.app/invite/something-new");
		expect(openInBrowser).toHaveBeenCalledWith("https://lesefluss.app/invite/something-new");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("stores the link and sends the user to onboarding when it is not finished", async () => {
		const { handle, navigate } = setup({ onboardingCompleted: false });
		await handle(INVITE);
		expect(navigate).toHaveBeenCalledWith({ to: "/onboarding", replace: true });
		expect(await takePendingLink()).toEqual({ kind: "invite", token: TOKEN });
	});

	it("collapses a cold-start double delivery but handles the same link again later", async () => {
		const { handle, navigate, advance } = setup();
		await handle(INVITE);
		await handle(INVITE);
		expect(navigate).toHaveBeenCalledTimes(1);
		advance(5_000);
		await handle(INVITE);
		expect(navigate).toHaveBeenCalledTimes(2);
	});

	describe("pair links", () => {
		const PAIR = "https://lesefluss.app/pair#ABCDEFGH.JKLMNPQRSTUVWXYZ";

		it("hands the code to the storage screen without storing a pending link", async () => {
			const { handle, navigate } = setup();
			await handle(PAIR);
			expect(navigate).toHaveBeenCalledWith({ to: "/tabs/settings/storage" });
			expect(takePendingPairCode()).toEqual({ sid: "ABCDEFGH", secret: "JKLMNPQRSTUVWXYZ" });
			expect(await takePendingLink()).toBeNull();
			expect([...store.values()].join()).not.toContain("JKLMNPQRSTUVWXYZ");
		});

		it("before onboarding says to sign in first and keeps nothing", async () => {
			const { handle, navigate, notify } = setup({ onboardingCompleted: false });
			await handle(PAIR);
			expect(notify).toHaveBeenCalledWith("Sign in to Lesefluss first, then scan the code again.");
			expect(navigate).not.toHaveBeenCalled();
			expect(takePendingPairCode()).toBeNull();
			expect(await takePendingLink()).toBeNull();
		});

		it("a cut-off code is reported, never opened in the browser", async () => {
			const { handle, navigate, openInBrowser, notify } = setup();
			await handle("https://lesefluss.app/pair#ABCDEFGH.JKLM");
			expect(notify).toHaveBeenCalledTimes(1);
			expect(navigate).not.toHaveBeenCalled();
			expect(openInBrowser).not.toHaveBeenCalled();
		});
	});
});
