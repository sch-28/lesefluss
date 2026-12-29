import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { DrawTurns } from "../draw-turns";
import type { PageNav } from "../layout-views/pages";
import { usePageTurns } from "../use-page-turns";

const volume = vi.hoisted(() => ({ press: null as ((key: string) => void) | null }));
vi.mock("@/services/volume-keys", () => ({
	setVolumeKeysEnabled: vi.fn(),
	subscribeVolumeKeys: (handler: (key: string) => void) => {
		volume.press = handler;
	},
}));

type Shown = { isDrawing: boolean; shown?: number[]; isScroll?: boolean; isStroking?: boolean };
const view = { step: vi.fn(), turnTo: vi.fn() } as unknown as PageNav;
const marks = { live: vi.fn(), closeNote: vi.fn(), pick: vi.fn() };
let turns: DrawTurns | null = null;

function Probe({ isDrawing, shown = [4], isScroll = false, isStroking = false }: Shown) {
	marks.live.mockReturnValue(isStroking ? {} : null);
	const drawing = { isOn: isDrawing, marks } as unknown as Parameters<typeof usePageTurns>[1];
	const pages = { shown, count: 10, isScroll };
	turns = usePageTurns(view, drawing, { enabled: true, invert: false }, pages, "ltr", null);
	return null;
}

const press = (key: string) =>
	act(async () => {
		window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
		window.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
	});

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
	vi.clearAllMocks();
});

describe("page turns from the keyboard while drawing (LESE-439.1)", () => {
	it("turns with the arrows, Page keys, Home and End, and leaves Space to moving the page", async () => {
		rendered = await render(<Probe isDrawing />);
		for (const key of ["ArrowRight", "ArrowLeft", "PageDown", " ", "Home", "End"]) await press(key);
		expect(vi.mocked(view.step).mock.calls).toEqual([[1], [-1], [1]]);
		expect(vi.mocked(view.turnTo).mock.calls).toEqual([[0], [9]]);
		expect(marks.closeNote, "a note is kept before its page goes").toHaveBeenCalledTimes(5);
		expect(marks.pick, "nothing picked stays behind").toHaveBeenLastCalledWith(null);
		await rendered.rerender(<Probe isDrawing={false} />);
		expect(turns).toBeNull();
		await press(" ");
		expect(view.step).toHaveBeenLastCalledWith(1);
	});

	it("stops at the ends, a spread's last page too, so no end page opens over the drawing", async () => {
		rendered = await render(<Probe isDrawing shown={[8, 9]} />);
		expect(turns).toMatchObject({ isFirst: false, isLast: true });
		await press("ArrowRight");
		expect(view.step).not.toHaveBeenCalled();
		await rendered.rerender(<Probe isDrawing shown={[0]} />);
		expect(turns).toMatchObject({ isFirst: true, isLast: false });
		await press("ArrowLeft");
		expect(view.step).not.toHaveBeenCalled();
	});

	it("a volume key turns as the arrows do, and stops at the last page", async () => {
		rendered = await render(<Probe isDrawing />);
		volume.press?.("down");
		expect(vi.mocked(view.step).mock.calls).toEqual([[1]]);
		await rendered.rerender(<Probe isDrawing shown={[9]} />);
		volume.press?.("down");
		expect(view.step).toHaveBeenCalledTimes(1);
	});

	it("turns no page under a stroke, nor in Scroll", async () => {
		rendered = await render(<Probe isDrawing isStroking />);
		await press("ArrowRight");
		await rendered.rerender(<Probe isDrawing isScroll />);
		await press("ArrowRight");
		expect(turns).toBeNull();
		expect(view.step).not.toHaveBeenCalled();
	});
});
