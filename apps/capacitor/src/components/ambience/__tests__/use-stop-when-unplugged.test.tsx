import { act, useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AmbiencePlan } from "@/services/ambience/plan";
import { click, type Rendered, render } from "@/test/render";

const MIX = '{"master":0.5,"layers":{"rain":0.5}}';
const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	settings: { ambienceMix: "", ambienceOn: true, ambienceAutoStart: true },
	plans: [] as AmbiencePlan[],
}));
const native = vi.hoisted(() => ({ platform: "android", handlers: new Set<() => void>() }));

vi.mock("@capacitor/core", async (importActual) => {
	const actual = await importActual<typeof import("@capacitor/core")>();
	const noisy = {
		addListener: async (_: string, handler: () => void) => {
			native.handlers.add(handler);
			return { remove: async () => void native.handlers.delete(handler) };
		},
	};
	return {
		...actual,
		Capacitor: { ...actual.Capacitor, getPlatform: () => native.platform },
		registerPlugin: (name: string) => (name === "NoisyAudio" ? noisy : actual.registerPlugin(name)),
	};
});
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({
			data: useSyncExternalStore(
				(listener) => {
					row.listeners.add(listener);
					return () => void row.listeners.delete(listener);
				},
				() => row.settings,
			),
		}),
	},
}));
vi.mock("@/hooks/use-auto-save-settings", () => ({
	useAutoSaveSettings: () => ({
		updateSetting: (key: string, value: unknown) => {
			row.settings = { ...row.settings, [key]: value };
			for (const listener of row.listeners) listener();
		},
	}),
}));
vi.mock("@/services/ambience/engine", () => ({
	createBrowserEngine: () => ({
		apply: (plan: AmbiencePlan) => void row.plans.push(plan),
		retry: () => {},
		skip: () => {},
	}),
}));

const { useAmbienceInReader } = await import("@/services/ambience/use-ambience");
const { useStartStop } = await import("../use-start-stop");
const { useStopWhenUnplugged } = await import("../use-stop-when-unplugged");

const Reader = () => {
	useAmbienceInReader();
	useStopWhenUnplugged();
	const { start } = useStartStop();
	return (
		<button type="button" onClick={start}>
			Start
		</button>
	);
};
const isPlaying = () => row.plans.at(-1)?.mode === "playing";
const unplug = () =>
	act(async () => {
		for (const handler of [...native.handlers]) handler();
	});
let visibility: DocumentVisibilityState = "visible";
const show = (next: DocumentVisibilityState) =>
	act(async () => {
		visibility = next;
		document.dispatchEvent(new Event("visibilitychange"));
	});

let view: Rendered | undefined;
beforeEach(() => {
	row.settings = { ambienceMix: MIX, ambienceOn: true, ambienceAutoStart: true };
	native.platform = "android";
	visibility = "visible";
	vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	native.handlers.clear();
	vi.restoreAllMocks();
});

it("unplugged headphones stop the mix for good, though it starts with a book", async () => {
	view = await render(<Reader />);
	await vi.waitFor(() => expect(isPlaying()).toBe(true));
	await unplug();
	expect(isPlaying()).toBe(false);
	expect(row.settings.ambienceOn).toBe(false);
	await show("hidden");
	await show("visible");
	expect(isPlaying()).toBe(false);
	await click(view.getButton("Start"));
	expect(isPlaying()).toBe(true);
	await unplug();
	expect(isPlaying()).toBe(false);
});

it("nothing changes while the mix is off or the app is in the background", async () => {
	view = await render(<Reader />);
	await vi.waitFor(() => expect(isPlaying()).toBe(true));
	const late = [...native.handlers];
	await show("hidden");
	for (const handler of late) handler();
	await unplug();
	expect(row.settings.ambienceOn).toBe(true);
	await show("visible");
	expect(isPlaying()).toBe(true);

	row.settings = { ...row.settings, ambienceOn: false };
	await act(async () => {
		for (const listener of row.listeners) listener();
	});
	const before = row.plans.length;
	await unplug();
	expect(native.handlers.size).toBe(0);
	expect(row.plans).toHaveLength(before);
});

it("asks for nothing outside Android", async () => {
	native.platform = "ios";
	view = await render(<Reader />);
	await vi.waitFor(() => expect(isPlaying()).toBe(true));
	expect(native.handlers.size).toBe(0);
});
