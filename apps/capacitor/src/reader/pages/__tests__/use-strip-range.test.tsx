import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "@/test/render";
import { stripGeometry } from "../strip-geometry";
import { STILL_MS } from "../strip-motion";
import { type StripRange, useStripRange } from "../use-strip-range";

const seen: { range?: StripRange; read?: () => void } = {};

function Probe({ host, pages, opening }: { host: HTMLDivElement; pages: number; opening: number }) {
	const [range, read] = useStripRange(
		{ current: host },
		{ current: stripGeometry(new Array(pages).fill(1000)) },
		opening,
	);
	seen.range = range;
	seen.read = read;
	return null;
}

function strip(scrollTop: number) {
	const el = document.createElement("div");
	Object.defineProperty(el, "clientHeight", { value: 800 });
	el.scrollTop = scrollTop;
	return el;
}

const read = () => act(() => seen.read?.());

describe("useStripRange", () => {
	afterEach(() => vi.useRealTimers());

	it("counts a strip opened mid-book as still, moving while it scrolls, still again once it stops", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const host = strip(4000);
		await render(<Probe host={host} pages={20} opening={4} />);
		read();
		expect(seen.range).toEqual({ first: 4, last: 4, middle: 4, heading: 1, isMoving: false });

		host.scrollTop = 3500;
		read();
		expect(seen.range).toMatchObject({ first: 3, middle: 3, heading: -1, isMoving: true });

		act(() => vi.advanceTimersByTime(STILL_MS + 1));
		expect(seen.range).toMatchObject({ middle: 3, heading: -1, isMoving: false });
	});

	it("leaves no timer behind once unmounted mid-scroll", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
		const host = strip(0);
		const view = await render(<Probe host={host} pages={5} opening={0} />);
		read();
		host.scrollTop = 500;
		read();
		expect(vi.getTimerCount()).toBe(1);
		view.unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});
