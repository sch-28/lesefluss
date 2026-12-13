import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import { useDrawingKeys } from "../use-drawing-keys";

type Keys = Pick<PageDrawing, "isOn" | "done" | "undo" | "redo" | "marks">;

function Probe({ keys }: { keys: Keys }) {
	useDrawingKeys(keys);
	return null;
}

const picked = { id: "m1" };
const drawing = (): Keys => ({
	isOn: true,
	done: vi.fn(),
	undo: vi.fn(),
	redo: vi.fn(),
	marks: { picked: () => picked, remove: vi.fn() } as unknown as PageDrawing["marks"],
});

const press = (init: KeyboardEventInit, takenByOverlay = false) =>
	act(async () => {
		const popover = document.createElement("div");
		document.body.append(popover);
		if (takenByOverlay) popover.addEventListener("keydown", (event) => event.preventDefault());
		popover.dispatchEvent(
			new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }),
		);
		popover.remove();
	});

let shown: Rendered | undefined;
afterEach(() => {
	shown?.unmount();
	shown = undefined;
});

describe("drawing mode keys (LESE-297)", () => {
	it("an Escape a popover took closes only the popover, a free Escape ends drawing", async () => {
		const keys = drawing();
		shown = await render(<Probe keys={keys} />);
		await press({ key: "Escape" }, true);
		expect(keys.done).not.toHaveBeenCalled();
		await press({ key: "Escape" });
		expect(keys.done).toHaveBeenCalledOnce();
	});

	it("undoes, redoes and deletes the picked mark", async () => {
		const keys = drawing();
		shown = await render(<Probe keys={keys} />);
		await press({ key: "z", ctrlKey: true });
		await press({ key: "Z", ctrlKey: true, shiftKey: true });
		await press({ key: "y", metaKey: true });
		await press({ key: "Delete" });
		expect(keys.undo).toHaveBeenCalledOnce();
		expect(keys.redo).toHaveBeenCalledTimes(2);
		expect(keys.marks.remove).toHaveBeenCalledWith([picked]);
	});
});
