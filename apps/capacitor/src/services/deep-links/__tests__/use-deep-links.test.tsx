import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const events = vi.hoisted(() => ({
	receives: true,
	launch: [] as string[],
	listeners: new Set<(url: string) => void>(),
	launchReads: 0,
}));
const navigate = vi.hoisted(() => vi.fn(async (_to: { params?: { token?: string } }) => {}));

vi.mock("@tanstack/react-router", () => ({
	useRouter: () => ({ navigate, history: { canGoBack: () => true } }),
}));
vi.mock("@capacitor/browser", () => ({ Browser: { open: vi.fn() } }));
vi.mock("@capacitor/preferences", () => ({
	Preferences: { get: async () => ({ value: null }), set: async () => {}, remove: async () => {} },
}));
vi.mock("../../db/queries", () => ({
	queries: { getSettings: async () => ({ onboardingCompleted: true }) },
}));
vi.mock("../../platform/app-events", () => ({
	receivesAppLinks: () => events.receives,
	getLaunchUrls: async () => {
		events.launchReads++;
		return events.launch;
	},
	onAppUrlOpen: (handler: (url: string) => void) => {
		events.listeners.add(handler);
		return () => events.listeners.delete(handler);
	},
}));

const { useDeepLinks } = await import("../use-deep-links");

const TOKEN_STEM = "Ab3dEf7hIj9kLmNoPqRsTuVwXyZ0123456789_-ab";
const invite = (n: number) => `https://lesefluss.app/invite/${TOKEN_STEM}${n}${n}`;
const invitedTokens = () =>
	navigate.mock.calls
		.map(([to]) => to)
		.flatMap((to) => (to.params?.token ? [to.params.token] : []));

function Probe() {
	useDeepLinks();
	return null;
}

let view: Rendered | undefined;
beforeEach(() => {
	Object.assign(events, { receives: true, launch: [], launchReads: 0 });
	events.listeners.clear();
	navigate.mockClear();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));

describe("useDeepLinks", () => {
	it("listens for nothing where links do not open the app", async () => {
		events.receives = false;
		view = await render(<Probe />);
		await settle();
		expect(events.listeners.size).toBe(0);
		expect(events.launchReads).toBe(0);
	});

	it("opens every launch link and every later link", async () => {
		events.launch = [invite(1), invite(2)];
		view = await render(<Probe />);
		await settle();
		for (const listener of events.listeners) listener(invite(3));
		await settle();
		expect(invitedTokens().map((token) => token.slice(-2))).toEqual(["11", "22", "33"]);
	});

	it("stops listening when unmounted", async () => {
		view = await render(<Probe />);
		await settle();
		expect(events.listeners.size).toBe(1);
		view.unmount();
		view = undefined;
		expect(events.listeners.size).toBe(0);
	});
});
