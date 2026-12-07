import { describe, expect, it, vi } from "vitest";

const success = vi.hoisted(() => vi.fn());
vi.mock("../../../components/toast", () => ({ toast: { success } }));

const { announceDisplay, displayTarget } = await import("../collection-display-toast");

describe("announceDisplay", () => {
	it("offers Show and no Undo on the display toast: switching back is the same toggle", () => {
		const show = vi.fn();
		announceDisplay("c1", true, show);
		const [message, options] = success.mock.calls[0];
		expect(message).toBe(
			"Shown as one card. Its books left the library list; search still finds them.",
		);
		expect(options).toMatchObject({ id: "collection-display-c1", action: { label: "Show" } });
		expect(options.secondAction).toBeUndefined();
		options.action.onClick();
		expect(show).toHaveBeenCalledOnce();
	});

	it("shows a card at the library root and a shelf as its filter", () => {
		expect(displayTarget("c1", true)).toEqual({ to: "/tabs/library", search: {} });
		expect(displayTarget("c1", false)).toEqual({
			to: "/tabs/library",
			search: { collection: "c1" },
		});
	});
});
