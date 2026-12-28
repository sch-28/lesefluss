import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import type { AmbiencePlan } from "../plan";

vi.mock("@/services/db/hooks", () => {
	const data = { ambienceOn: true, ambienceMix: '{"master":0.5,"layers":{"rain":0.5}}' };
	return { queryHooks: { useSettings: () => ({ data }) } };
});
const plans = vi.hoisted(() => [] as AmbiencePlan[]);
vi.mock("../engine", () => ({
	createBrowserEngine: () => ({
		apply: (plan: AmbiencePlan) => void plans.push(plan),
		retry: () => {},
	}),
}));

const { useAmbienceInReader } = await import("../use-ambience");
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
