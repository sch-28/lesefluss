import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import type { JumpHistory } from "../../position/jump-history";
import { JumpSteps } from "../jump-steps";

function history(earlier: number, later: number) {
	let steps = { earlier, later };
	let notify = () => {};
	const controller: JumpHistory = {
		jumpSteps: () => steps,
		onJumpSteps: (fn) => {
			notify = fn;
			return () => {};
		},
		stepJump: vi.fn(),
		unrecorded: (move) => move(),
	};
	const set = (next: typeof steps) =>
		act(async () => {
			steps = next;
			notify();
		});
	return { controller, set };
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("the jump steps in the browse strip", () => {
	it("show from two spots on, step back and on, and grey out an end", async () => {
		const { controller, set } = history(1, 0);
		view = await render(<JumpSteps controller={controller} />);
		expect(view.queryButton("Earlier place"), "one spot is Back's alone").toBeNull();

		await set({ earlier: 2, later: 0 });
		expect(view.getButton("Earlier place").getAttribute("aria-disabled")).toBe("false");
		expect(view.getButton("Later place").getAttribute("aria-disabled")).toBe("true");
		await act(async () => view?.getButton("Later place").click());
		expect(controller.stepJump, "a step at its end does nothing").not.toHaveBeenCalled();
		await act(async () => view?.getButton("Earlier place").click());
		expect(controller.stepJump).toHaveBeenCalledWith(-1);

		await set({ earlier: 0, later: 2 });
		expect(view.getButton("Earlier place").getAttribute("aria-disabled")).toBe("true");
		await act(async () => view?.getButton("Later place").click());
		expect(controller.stepJump).toHaveBeenLastCalledWith(1);
	});
});
