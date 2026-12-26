import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "@/test/render";
import type { AutoScrollOwner } from "../../position/auto-scroll";
import type { PositionController } from "../../position/types";
import { type AutoScroll, useAutoScroll } from "../use-auto-scroll";

const info = vi.hoisted(() => vi.fn());
vi.mock("@/components/toast", () => ({ toast: { info } }));
vi.mock("@/hooks/use-reader-input-settings", () => ({
	useReaderInputSettings: () => ({ autoScrollSpeed: 60, setAutoScrollSpeed: () => {} }),
}));

let frames: FrameRequestCallback[] = [];
let clock = 0;
async function frame(ms: number) {
	clock += ms;
	const due = frames;
	frames = [];
	await act(async () => {
		for (const fn of due) fn(clock);
	});
}

function owner(): AutoScrollOwner & { current: boolean } {
	const handle = {
		current: true,
		moved: vi.fn(),
		stop: vi.fn(() => {
			handle.current = false;
		}),
		isCurrent: () => handle.current,
	};
	return handle;
}

let latest: AutoScroll;
function Probe(props: {
	controller: PositionController;
	scroller: HTMLElement;
	blocked?: boolean;
}) {
	latest = useAutoScroll(props.controller, props.scroller, props.blocked ?? false);
	return null;
}

function scrollerOf(max = Number.POSITIVE_INFINITY) {
	const el = document.createElement("div");
	el.style.lineHeight = "30px";
	let top = 0;
	Object.defineProperty(el, "scrollTop", {
		get: () => top,
		set: (y: number) => {
			top = Math.min(max, y);
		},
	});
	document.body.append(el);
	return el;
}

let view: Rendered | undefined;
beforeEach(() => {
	frames = [];
	clock = 0;
	vi.spyOn(performance, "now").mockImplementation(() => clock);
	vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => frames.push(fn));
	vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.replaceChildren();
});

describe("auto-scroll (§17 I26)", () => {
	it("scrolls speed lines a minute and reports each move to its owner", async () => {
		const handle = owner();
		const controller = {
			autoScroll: () => handle,
			browseAnchor: () => null,
		} as unknown as PositionController;
		const scroller = scrollerOf();
		view = await render(<Probe controller={controller} scroller={scroller} />);
		await act(async () => latest.start());
		expect(latest.status).toBe("running");
		for (let i = 0; i < 10; i++) await frame(100);
		// 60 lines a minute of 30px: 30px a second.
		expect(scroller.scrollTop).toBe(30);
		expect(handle.moved).toHaveBeenCalled();
	});

	it("says it reads from the browsed spot when started while browsing, and not when reading (LESE-416.1)", async () => {
		info.mockClear();
		let anchor: { word: number; offsetPx: number } | null = { word: 10, offsetPx: 0 };
		const controller = {
			autoScroll: () => {
				anchor = null;
				return owner();
			},
			browseAnchor: () => anchor,
			word: () => 500,
		} as unknown as PositionController;
		const scroller = scrollerOf();
		view = await render(<Probe controller={controller} scroller={scroller} />);
		await act(async () => latest.start());
		expect(info).toHaveBeenCalledWith("Reading from here", expect.anything());

		info.mockClear();
		await act(async () => latest.close());
		await act(async () => latest.start());
		expect(info, "not browsing: the place was already the reading one").not.toHaveBeenCalled();
	});

	it("pauses once the controller took the position over", async () => {
		const handle = owner();
		const controller = {
			autoScroll: () => handle,
			browseAnchor: () => null,
		} as unknown as PositionController;
		view = await render(<Probe controller={controller} scroller={scrollerOf()} />);
		await act(async () => latest.start());
		handle.current = false;
		await frame(100);
		expect(latest.status).toBe("paused");
		expect(frames).toHaveLength(0);
	});

	it("pauses at the book's end, with the owner stopped", async () => {
		const handle = owner();
		const controller = {
			autoScroll: () => handle,
			browseAnchor: () => null,
		} as unknown as PositionController;
		view = await render(<Probe controller={controller} scroller={scrollerOf(6)} />);
		await act(async () => latest.start());
		for (let i = 0; i < 20 && latest.status === "running"; i++) await frame(100);
		expect(latest.status).toBe("paused");
		expect(handle.stop).toHaveBeenCalled();
	});

	it("stops when read-aloud or RSVP starts, and cannot start then", async () => {
		const handle = owner();
		const controller = {
			autoScroll: () => handle,
			browseAnchor: () => null,
		} as unknown as PositionController;
		const scroller = scrollerOf();
		view = await render(<Probe controller={controller} scroller={scroller} />);
		await act(async () => latest.start());
		await view.rerender(<Probe controller={controller} scroller={scroller} blocked />);
		expect(latest.status).toBe("off");
		expect(handle.stop).toHaveBeenCalled();
		expect(latest.canStart).toBe(false);
	});
});
