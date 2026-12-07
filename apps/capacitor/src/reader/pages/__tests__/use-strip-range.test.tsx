import { act } from "react";
import { describe, expect, it } from "vitest";
import { render } from "@/test/render";
import { stripGeometry } from "../strip-geometry";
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
	it("reads a strip opened mid-book at its opening page, then the way it last moved", async () => {
		const host = strip(4000);
		await render(<Probe host={host} pages={20} opening={4} />);
		read();
		expect(seen.range).toEqual({ first: 4, last: 4, middle: 4, heading: 1 });

		host.scrollTop = 3500;
		read();
		expect(seen.range).toEqual({ first: 3, last: 4, middle: 3, heading: -1 });

		read();
		expect(seen.range, "a read without a move keeps the heading").toMatchObject({ heading: -1 });
	});
});
