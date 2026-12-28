import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import type { LayerStatus } from "../engine";
import type { AmbiencePlan } from "../plan";

vi.mock("@/services/db/hooks", () => {
	const ambienceMix = '{"master":0.5,"layers":{"rain":0.5,"piano":0.4}}';
	const data = { ambienceOn: true, ambienceMix };
	return { queryHooks: { useSettings: () => ({ data }) } };
});
const plans = vi.hoisted(() => [] as AmbiencePlan[]);
vi.mock("../engine", () => ({
	createBrowserEngine: () => ({
		apply: (plan: AmbiencePlan) => void plans.push(plan),
		retry: () => {},
		skip: () => {},
	}),
}));

const { useAmbienceInReader, useHeardLayers } = await import("../use-ambience");
const { ambience } = await import("../ambience");
const Reader = () => {
	useAmbienceInReader();
	return null;
};
let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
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

it("a piano without a piece on the device is not among the sounds heard", async () => {
	const Heard = () =>
		useHeardLayers()
			.map(({ id }) => id)
			.join();
	const stateWith = (piano: LayerStatus) => ({
		...ambience.state(),
		statuses: { rain: "playing", piano } as const,
	});
	const state = vi.spyOn(ambience, "state");
	state.mockReturnValue(stateWith("not-downloaded"));
	expect((await render(<Heard />)).text()).toBe("rain");
	state.mockReturnValue(stateWith("playing"));
	expect((await render(<Heard />)).text()).toBe("rain,piano");
});
