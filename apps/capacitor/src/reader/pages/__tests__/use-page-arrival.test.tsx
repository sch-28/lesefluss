import type { PageTurnStyle } from "@lesefluss/core";
import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTLE_MS } from "@/pages/reader/drag-turn";
import { type Rendered, render } from "../../../test/render";
import { usePageArrival } from "../use-page-arrival";

let view: Rendered | undefined;
let arrival: ReturnType<typeof usePageArrival> = null;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.useRealTimers();
	vi.restoreAllMocks();
});

type Props = {
	index: number;
	style?: PageTurnStyle | null;
	direction?: "ltr" | "rtl";
	isDragging?: boolean;
};
function At({ index, style = "page", direction = "ltr", isDragging = false }: Props) {
	const host = useRef<HTMLDivElement>(null);
	arrival = usePageArrival({
		style,
		index,
		direction,
		host,
		stepTo: (by) => Math.min(9, Math.max(0, index + by)),
		pageWidth: null,
		isDragging,
	});
	return <div ref={host} />;
}

const open = async (props: Props) => {
	vi.useFakeTimers();
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(300);
	view = await render(<At {...props} />);
};
const turnTo = (props: Props) => act(async () => view?.rerender(<At {...props} />));
const tick = (ms: number) =>
	act(async () => {
		vi.advanceTimersByTime(ms);
	});

describe("a tap or key turn in the selected style (LESE-295)", () => {
	it("Page: the page left lies on top and leaves; the new one waits under it, then shows alone", async () => {
		await open({ index: 3 });
		await turnTo({ index: 4 });
		expect(arrival?.other).toBe(3);
		expect(arrival?.neighbour.transform).toBe("translateX(0px)");
		expect(arrival?.neighbour.zIndex).toBe(2);
		await tick(20);
		expect(arrival?.neighbour.transform).toBe("translateX(-300px)");
		expect(arrival?.page.transform).toBe("translateX(0px)");
		await tick(SETTLE_MS);
		expect(arrival).toBeNull();
	});

	it("Slide: both move together; back comes in from the left", async () => {
		await open({ index: 3, style: "slide" });
		await turnTo({ index: 2, style: "slide" });
		expect(arrival?.page.transform).toBe("translateX(-300px)");
		await tick(20);
		expect(arrival?.page.transform).toBe("translateX(0px)");
		expect(arrival?.neighbour.transform).toBe("translateX(300px)");
	});

	it("right to left, a forward turn leaves to the right", async () => {
		await open({ index: 3, style: "slide", direction: "rtl" });
		await turnTo({ index: 4, direction: "rtl" });
		await tick(20);
		expect(arrival?.neighbour.transform).toBe("translateX(300px)");
	});

	it("a jump, a drag's own turn and turns not animated show at once", async () => {
		await open({ index: 3 });
		await turnTo({ index: 7 });
		expect(arrival).toBeNull();
		await turnTo({ index: 8, isDragging: true });
		expect(arrival).toBeNull();
		view?.unmount();
		await open({ index: 3, style: null });
		await turnTo({ index: 4, style: null });
		expect(arrival).toBeNull();
	});
});
