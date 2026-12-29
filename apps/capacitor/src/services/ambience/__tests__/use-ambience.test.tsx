import { act, useSyncExternalStore } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import { READER_GRACE_MS } from "../controller";
import type { LayerStatus } from "../engine";
import type { AmbiencePlan } from "../plan";

const MIX = '{"master":0.5,"layers":{"rain":0.5,"piano":0.4}}';
const OTHER = '{"master":0.2,"layers":{"fire":0.3}}';
const row = vi.hoisted(() => ({
	listeners: new Set<() => void>(),
	data: {
		ambienceOn: true,
		ambienceAutoStart: true,
		ambienceMix: '{"master":0.5,"layers":{"rain":0.5,"piano":0.4}}',
	},
}));
const subscribe = (listener: () => void) => {
	row.listeners.add(listener);
	return () => void row.listeners.delete(listener);
};
const store = (patch: Partial<typeof row.data>) =>
	act(async () => {
		row.data = { ...row.data, ...patch };
		for (const listener of row.listeners) listener();
	});
vi.mock("@/services/db/hooks", () => {
	return {
		queryHooks: { useSettings: () => ({ data: useSyncExternalStore(subscribe, () => row.data) }) },
	};
});
const plans = vi.hoisted(() => [] as AmbiencePlan[]);
vi.mock("../engine", () => ({
	createBrowserEngine: () => ({
		apply: (plan: AmbiencePlan) => void plans.push(plan),
		retry: () => {},
		skip: () => {},
	}),
}));

const { useAmbienceInReader, useAmbiencePreview, useHeardLayers, useSavedAmbience } = await import(
	"../use-ambience"
);
const { ambience } = await import("../ambience");
const Reader = () => {
	useAmbienceInReader();
	return null;
};
let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
	visibility = "visible";
	vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => void vi.restoreAllMocks());

it("a reader closed in the background starts no sound on its way out", async () => {
	const view = await render(<Reader />);
	await vi.waitFor(() => expect(plans.at(-1)?.mode).toBe("playing"));
	visibility = "hidden";
	await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
	expect(plans.at(-1)?.mode).toBe("held");
	const before = plans.length;
	view.unmount();
	expect(plans.slice(before).map((plan) => plan.mode)).not.toContain("playing");
});

it("a sound that still loads or is not on the device is not among the sounds heard", async () => {
	const Heard = () =>
		useHeardLayers()
			.map(({ id }) => id)
			.join();
	const stateWith = (piano: LayerStatus) => ({
		...ambience.state(),
		statuses: { rain: "playing", piano } as const,
		isStarted: true,
	});
	const state = vi.spyOn(ambience, "state");
	state.mockReturnValue(stateWith("not-downloaded"));
	expect((await render(<Heard />)).text()).toBe("rain");
	state.mockReturnValue(stateWith("loading"));
	expect((await render(<Heard />)).text()).toBe("rain");
	state.mockReturnValue(stateWith("playing"));
	expect((await render(<Heard />)).text()).toBe("rain,piano");
});

it("a mix synced in while one plays is not heard until Start, and Start takes it", async () => {
	const Shown = () => {
		const { mix, isRunning } = useSavedAmbience();
		return <i>{`${isRunning} ${Object.keys(mix.layers).join()}`}</i>;
	};
	const view = await render(
		<>
			<Reader />
			<Shown />
		</>,
	);
	const playing = () => plans.at(-1)?.layers.map(({ id }) => id);
	await vi.waitFor(() => expect(plans.at(-1)?.mode).toBe("playing"));
	const before = plans.length;
	ambience.keepPlaying(OTHER);
	await store({ ambienceMix: OTHER });
	expect(view.text()).toBe("true rain,piano");
	for (const plan of plans.slice(before))
		expect(plan).toMatchObject({ mode: "playing", master: 0.5 });
	expect(playing()).toEqual(["rain", "piano"]);
	await act(async () => ambience.start());
	expect(view.text()).toBe("true fire");
	expect(playing()).toEqual(["fire"]);
	view.unmount();
	await store({ ambienceMix: MIX });
});

it("a synced empty mix does not cut the sound off either", async () => {
	const view = await render(<Reader />);
	await vi.waitFor(() => expect(plans.at(-1)?.mode).toBe("playing"));
	const empty = '{"master":0.5,"layers":{}}';
	ambience.keepPlaying(empty);
	await store({ ambienceMix: empty, ambienceOn: false });
	expect(plans.at(-1)).toMatchObject({ mode: "playing", master: 0.5 });
	await act(async () => ambience.stop());
	expect(plans.at(-1)?.mode).toBe("released");
	view.unmount();
	await store({ ambienceMix: MIX, ambienceOn: true });
});

it("the settings page plays from a tap and is silent once it is closed", async () => {
	const Page = () => {
		useAmbiencePreview();
		const { isRunning, startsWithBook } = useSavedAmbience();
		return <i>{`${isRunning} ${startsWithBook}`}</i>;
	};
	// The books closed by the tests above are past their grace.
	await vi.waitFor(() => expect(ambience.state().isStarted).toBe(false), 3 * READER_GRACE_MS);
	const view = await render(<Page />);
	expect(view.text()).toBe("false true");
	expect(plans.at(-1)?.mode).not.toBe("playing");
	await act(async () => ambience.start());
	expect(view.text()).toBe("true false");
	expect(plans.at(-1)?.mode).toBe("playing");
	view.unmount();
	expect(plans.at(-1)?.mode).toBe("released");
});
