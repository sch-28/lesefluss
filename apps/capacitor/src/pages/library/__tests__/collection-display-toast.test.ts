import { describe, expect, it, vi } from "vitest";

const success = vi.hoisted(() => vi.fn());
vi.mock("../../../components/toast", () => ({ toast: { success } }));

const { announceDisplay, displayTarget } = await import("../collection-display-toast");

describe("announceDisplay", () => {
	it("offers Undo and Show on the display toast", () => {
		const undo = vi.fn();
		const show = vi.fn();
		announceDisplay("c1", true, { undo, show });
		const [, options] = success.mock.calls[0];
		expect(options).toMatchObject({
			id: "collection-display-c1",
			action: { label: "Undo" },
			secondAction: { label: "Show" },
		});
		options.secondAction.onClick();
		expect(show).toHaveBeenCalledOnce();
		expect(undo).not.toHaveBeenCalled();
	});

	it("shows a card at the library root and a shelf as its filter", () => {
		expect(displayTarget("c1", true)).toEqual({ to: "/tabs/library", search: {} });
		expect(displayTarget("c1", false)).toEqual({
			to: "/tabs/library",
			search: { collection: "c1" },
		});
	});
});
