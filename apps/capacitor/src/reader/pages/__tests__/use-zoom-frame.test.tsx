import { useRef } from "react";
import { afterEach, expect, it } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { type PageDrawing, PageDrawingContext } from "../marks/page-drawing";
import type { ZoomFrame } from "../page-zoom";
import { useZoomFrame } from "../use-zoom-frame";

let view: Rendered | undefined;
afterEach(() => view?.unmount());

const rect = (top: number, bottom: number) => () => ({ top, bottom }) as DOMRect;
const SIZE = { width: 300, height: 400 };

it("the drawing dock and a gap take the page box's foot only while it is there (LESE-439)", async () => {
	let frame: ZoomFrame | null = null;
	function Host() {
		const host = useRef<HTMLDivElement>(null);
		frame = useZoomFrame({ setFrame() {} }, host, SIZE, SIZE);
		return (
			<div
				ref={(el) => {
					host.current = el;
					if (el) el.getBoundingClientRect = rect(0, 600);
				}}
				style={{ paddingBottom: "12px" }}
			/>
		);
	}
	const dock = document.createElement("div");
	dock.getBoundingClientRect = rect(520, 603);
	const at = (dock: HTMLElement | null) => (
		<PageDrawingContext.Provider value={{ dock } as unknown as PageDrawing}>
			<Host />
		</PageDrawingContext.Provider>
	);
	view = await render(at(null));
	expect(frame).toMatchObject({ foot: 0 });
	await view.rerender(at(dock));
	expect(frame).toMatchObject({ foot: 76 });
	await view.rerender(at(null));
	expect(frame).toMatchObject({ foot: 0 });
});
