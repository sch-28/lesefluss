import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopDeepLink } from "../../desktop";

type Listener = (event: unknown) => void;

const shell = vi.hoisted(() => ({
	desktop: false,
	native: true,
	launch: [] as string[],
	getCurrentCalls: 0,
	send: null as ((urls: string[]) => void) | null,
	resolveCurrent: null as (() => void) | null,
	failCurrent: false,
}));
const capacitor = vi.hoisted(() => ({
	listeners: new Map<string, Listener[]>(),
	launchUrl: undefined as string | undefined,
}));

vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform: () => shell.native } }));
vi.mock("@capacitor/app", () => ({
	App: {
		addListener: (name: string, listener: Listener) => {
			capacitor.listeners.set(name, [...(capacitor.listeners.get(name) ?? []), listener]);
			return Promise.resolve({
				remove: async () => {
					capacitor.listeners.set(
						name,
						(capacitor.listeners.get(name) ?? []).filter((l) => l !== listener),
					);
				},
			});
		},
		getLaunchUrl: async () => (capacitor.launchUrl ? { url: capacitor.launchUrl } : undefined),
	},
}));

function desktopDeepLink(): DesktopDeepLink {
	return {
		getCurrent: () => {
			shell.getCurrentCalls++;
			if (shell.failCurrent) return Promise.reject(new Error("ipc down"));
			const urls = shell.launch;
			shell.launch = [];
			return new Promise((resolve) => {
				shell.resolveCurrent = () => resolve(urls);
			});
		},
		onOpenUrl: (handler) => {
			shell.send = handler;
			return () => {
				shell.send = null;
			};
		},
	};
}

vi.mock("../../desktop", () => ({
	getDesktopBridge: () => (shell.desktop ? { deepLink: desktopDeepLink() } : null),
}));

const events = await import("../app-events");

function emitCapacitor(name: string, event: unknown) {
	for (const listener of capacitor.listeners.get(name) ?? []) listener(event);
}

beforeEach(() => {
	events.resetAppEventsForTests();
	capacitor.listeners.clear();
	capacitor.launchUrl = undefined;
	Object.assign(shell, {
		desktop: false,
		native: true,
		launch: [],
		getCurrentCalls: 0,
		send: null,
		resolveCurrent: null,
		failCurrent: false,
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("on Android", () => {
	it("passes appUrlOpen, getLaunchUrl and resume through the App plugin", async () => {
		const opened: string[] = [];
		const resumed = vi.fn();
		const offUrl = events.onAppUrlOpen((url) => opened.push(url));
		const offResume = events.onResume(resumed);
		await Promise.resolve();

		emitCapacitor("appUrlOpen", { url: "https://lesefluss.app/b/1" });
		emitCapacitor("resume", undefined);
		expect(opened).toEqual(["https://lesefluss.app/b/1"]);
		expect(resumed).toHaveBeenCalledTimes(1);

		offUrl();
		offResume();
		await Promise.resolve();
		emitCapacitor("appUrlOpen", { url: "https://lesefluss.app/b/2" });
		emitCapacitor("resume", undefined);
		expect(opened).toHaveLength(1);
		expect(resumed).toHaveBeenCalledTimes(1);
	});

	it("reads the launch link on every call and none without one", async () => {
		expect(await events.getLaunchUrls()).toEqual([]);
		capacitor.launchUrl = "https://lesefluss.app/b/1";
		expect(await events.getLaunchUrls()).toEqual(["https://lesefluss.app/b/1"]);
		expect(await events.getLaunchUrls()).toEqual(["https://lesefluss.app/b/1"]);
	});

	it("removes a listener that is dropped before the plugin added it", async () => {
		events.onAppUrlOpen(() => {})();
		await Promise.resolve();
		await Promise.resolve();
		expect(capacitor.listeners.get("appUrlOpen")).toEqual([]);
	});

	it("receives links on Android and the desktop, not on the web", () => {
		expect(events.receivesAppLinks()).toBe(true);
		shell.native = false;
		expect(events.receivesAppLinks()).toBe(false);
		shell.desktop = true;
		expect(events.receivesAppLinks()).toBe(true);
	});
});

describe("on the desktop", () => {
	beforeEach(() => {
		shell.desktop = true;
		shell.native = false;
	});

	it("gives every caller the same launch links and asks the shell once", async () => {
		shell.launch = ["lesefluss://cold"];
		const first = events.getLaunchUrls();
		const second = events.getLaunchUrls();
		shell.resolveCurrent?.();
		expect(await first).toEqual(["lesefluss://cold"]);
		expect(await second).toEqual(["lesefluss://cold"]);
		expect(await events.getLaunchUrls()).toEqual(["lesefluss://cold"]);
		expect(shell.getCurrentCalls).toBe(1);
	});

	it("sends each later link to every listener once", async () => {
		const deepLinks: string[] = [];
		const auth: string[] = [];
		events.onAppUrlOpen((url) => deepLinks.push(url));
		const offAuth = events.onAppUrlOpen((url) => auth.push(url));
		shell.resolveCurrent?.();
		await events.getLaunchUrls();

		shell.send?.(["lesefluss://a", "lesefluss://b"]);
		expect(deepLinks).toEqual(["lesefluss://a", "lesefluss://b"]);
		expect(auth).toEqual(["lesefluss://a", "lesefluss://b"]);

		offAuth();
		shell.send?.(["lesefluss://c"]);
		expect(deepLinks).toEqual(["lesefluss://a", "lesefluss://b", "lesefluss://c"]);
		expect(auth).toHaveLength(2);
	});

	it("starts with no launch links when the shell cannot be read, and still delivers later ones", async () => {
		shell.failCurrent = true;
		const opened: string[] = [];
		events.onAppUrlOpen((url) => opened.push(url));
		expect(await events.getLaunchUrls()).toEqual([]);
		shell.send?.(["lesefluss://later"]);
		expect(opened).toEqual(["lesefluss://later"]);
	});

	it("counts a link that arrives before the launch list as a launch link, not twice", async () => {
		shell.launch = ["lesefluss://cold"];
		const opened: string[] = [];
		events.onAppUrlOpen((url) => opened.push(url));
		const launch = events.getLaunchUrls();
		shell.send?.(["lesefluss://while-loading"]);
		shell.resolveCurrent?.();
		expect(await launch).toEqual(["lesefluss://cold", "lesefluss://while-loading"]);
		expect(opened).toEqual([]);
	});

	it("resumes when the window comes back from another app, not on a focus shuffle inside it", () => {
		vi.useFakeTimers();
		const resumed = vi.fn();
		const off = events.onResume(resumed);
		const hasFocus = vi.spyOn(document, "hasFocus");

		hasFocus.mockReturnValue(true);
		window.dispatchEvent(new Event("blur"));
		vi.runAllTimers();
		window.dispatchEvent(new Event("focus"));
		expect(resumed).not.toHaveBeenCalled();

		hasFocus.mockReturnValue(false);
		window.dispatchEvent(new Event("blur"));
		vi.runAllTimers();
		window.dispatchEvent(new Event("focus"));
		window.dispatchEvent(new Event("focus"));
		expect(resumed).toHaveBeenCalledTimes(1);

		off();
		window.dispatchEvent(new Event("blur"));
		vi.runAllTimers();
		window.dispatchEvent(new Event("focus"));
		expect(resumed).toHaveBeenCalledTimes(1);
		expect(capacitor.listeners.get("resume")).toBeUndefined();
		hasFocus.mockRestore();
	});

	it("resumes at most once per 30 s, however often the window comes back", () => {
		vi.useFakeTimers();
		const resumed = vi.fn();
		const off = events.onResume(resumed);
		const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
		const comeBack = () => {
			window.dispatchEvent(new Event("blur"));
			vi.runAllTimers();
			window.dispatchEvent(new Event("focus"));
		};

		comeBack();
		vi.advanceTimersByTime(29_000);
		comeBack();
		expect(resumed).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1_000);
		comeBack();
		expect(resumed).toHaveBeenCalledTimes(2);
		off();
		hasFocus.mockRestore();
	});
});
