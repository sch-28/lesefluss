import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const input = vi.hoisted(() => ({ isEinkMode: false }));
vi.mock("@/hooks/use-reader-input-settings", () => ({
	useReaderInputSettings: () => ({
		tapZones: "default",
		setTapZones: () => {},
		autoScrollSpeed: 12,
		setAutoScrollSpeed: () => {},
		isEinkMode: input.isEinkMode,
	}),
}));

const { ReaderInputSection } = await import("../reader-input-section");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	input.isEinkMode = false;
});

describe("Settings › Reader › Taps and scrolling (LESE-416.3)", () => {
	it("gives auto-scroll speed in lines/min, the unit of the reader's own control", async () => {
		view = await render(<ReaderInputSection />);
		expect(view.text()).toContain("Taps and scrolling");
		expect(view.text()).toContain("12 lines/min");
	});

	it("drops auto-scroll on e-ink, which reads in pages only", async () => {
		input.isEinkMode = true;
		view = await render(<ReaderInputSection />);
		expect(view.text()).toContain("Taps");
		expect(view.text()).not.toContain("Taps and scrolling");
		expect(view.text()).not.toContain("Auto-scroll speed");
	});
});
