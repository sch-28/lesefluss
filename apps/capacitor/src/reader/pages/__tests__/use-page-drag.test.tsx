import { act, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SETTLE_MS } from "@/pages/reader/drag-turn";
import { type Rendered, render } from "../../../test/render";
import { type PageDragInput, usePageDrag } from "../use-page-drag";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

let input: PageDragInput | undefined;

function Pages({ pageWidth }: { pageWidth: number | null }) {
	const host = useRef<HTMLDivElement>(null);
	const drag = usePageDrag({
		style: "page",
		index: 3,
		direction: "ltr",
		host,
		stepTo: (by) => 3 + by,
		turn: () => {},
		pageWidth,
	});
	input = drag.input;
	return (
		<div ref={host}>
			<div data-testid="page" style={drag.page} />
			<div data-testid="neighbour" style={drag.neighbour} />
		</div>
	);
}

async function backDrag(pageWidth: number | null, dx: number) {
	view = await render(<Pages pageWidth={pageWidth} />);
	const host = view.container.firstElementChild as HTMLElement;
	Object.defineProperty(host, "clientWidth", { value: 1000 });
	await act(async () => {
		input?.begin(-1);
	});
	await act(async () => {
		input?.move(dx);
	});
	return view.container.querySelector<HTMLElement>("[data-testid=neighbour]")?.style.transform;
}

describe("a page view drag's travel (LESE-295)", () => {
	it("brings a narrow page in from just off the view's edge, not a whole wide view away", async () => {
		expect(await backDrag(200, 0)).toBe("translateX(-600px)");
	});

	it("is the view's width for a page as wide as the view, or one not laid out yet", async () => {
		expect(await backDrag(1000, 100)).toBe("translateX(-900px)");
		view?.unmount();
		expect(await backDrag(null, 100)).toBe("translateX(-900px)");
	});
});

describe("a page view drag's phases (LESE-295)", () => {
	function Held({
		direction,
		turn,
		stepTo,
	}: {
		direction: "ltr" | "rtl";
		turn: (by: 1 | -1) => void;
		stepTo: (by: 1 | -1) => number;
	}) {
		const host = useRef<HTMLDivElement>(null);
		input = usePageDrag({
			style: "page",
			index: 3,
			direction,
			host,
			stepTo,
			turn,
			pageWidth: null,
		}).input;
		return <div ref={host} />;
	}
	const open = async (direction: "ltr" | "rtl" = "ltr", last = 9) => {
		vi.useFakeTimers();
		const turn = vi.fn();
		const stepTo = vi.fn((by: 1 | -1) => Math.min(last, Math.max(0, 3 + by)));
		view = await render(<Held direction={direction} turn={turn} stepTo={stepTo} />);
		Object.defineProperty(view.container.firstElementChild, "clientWidth", { value: 300 });
		return { turn, stepTo };
	};
	const step = (run: () => void) =>
		act(async () => {
			run();
		});
	afterEach(() => vi.useRealTimers());

	it("a short release slides back and never turns; one past a third turns exactly once", async () => {
		const { turn } = await open();
		await step(() => input?.begin(1));
		await step(() => input?.end(-40, 0));
		await step(() => vi.advanceTimersByTime(SETTLE_MS * 2));
		expect(turn).not.toHaveBeenCalled();
		await step(() => input?.begin(1));
		await step(() => input?.end(-200, 0));
		await step(() => vi.advanceTimersByTime(SETTLE_MS));
		expect(turn.mock.calls).toEqual([[1]]);
		await step(() => vi.advanceTimersByTime(2_000));
		expect(turn).toHaveBeenCalledOnce();
	});

	it("right to left, a finger moving left goes back", async () => {
		const { turn, stepTo } = await open("rtl");
		await step(() => input?.begin(1));
		expect(stepTo).toHaveBeenLastCalledWith(-1);
		await step(() => input?.end(-200, 0));
		await step(() => vi.advanceTimersByTime(SETTLE_MS));
		expect(turn.mock.calls).toEqual([[-1]]);
	});

	it("holds no turn past the last page, nor a second one while the first is held", async () => {
		await open("ltr", 3);
		let began: boolean | undefined;
		await step(() => {
			began = input?.begin(1);
		});
		expect(began).toBe(false);
		await step(() => input?.begin(-1));
		await step(() => {
			began = input?.begin(-1);
		});
		expect(began).toBe(false);
	});

	it("a turn from elsewhere while the page settles ends the drag at once, with no turn of its own", async () => {
		vi.useFakeTimers();
		const turn = vi.fn();
		const seen: { drag: ReturnType<typeof usePageDrag> | null } = { drag: null };
		function At({ index }: { index: number }) {
			const host = useRef<HTMLDivElement>(null);
			seen.drag = usePageDrag({
				style: "slide",
				index,
				direction: "ltr",
				host,
				stepTo: (by) => index + by,
				turn,
				pageWidth: null,
			});
			input = seen.drag.input;
			return <div ref={host} />;
		}
		view = await render(<At index={3} />);
		Object.defineProperty(view.container.firstElementChild, "clientWidth", { value: 300 });
		await step(() => input?.begin(1));
		await step(() => input?.end(-200, 0));
		expect(seen.drag?.to).toBe(4);
		await act(async () => view?.rerender(<At index={4} />));
		expect(seen.drag?.to, "the page turned by a key shows alone").toBeNull();
		await step(() => vi.advanceTimersByTime(2_000));
		expect(turn).not.toHaveBeenCalled();
	});
});
