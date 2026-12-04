import { afterEach, describe, expect, it, vi } from "vitest";
import { pageLayoutOf } from "@/services/page-layout";
import { flush, type Rendered, render } from "@/test/render";
import type { PageRenderer, PageSize } from "../../pages/page-renderer";

const { info, dismiss } = vi.hoisted(() => ({ info: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast: { info, dismiss } }));

const { isWebtoonPage, useWebtoonOffer } = await import("../use-webtoon-offer");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
	info.mockClear();
	dismiss.mockClear();
});

const rendererOf = (sizeOf: (index: number) => PageSize) => {
	const measure = vi.fn(async (index: number) => sizeOf(index));
	return {
		renderer: { pageCount: 10, measure } as unknown as PageRenderer,
		measure,
	};
};

function Probe(props: { id: string; renderer: PageRenderer | null; layout: "single" | "scroll" }) {
	useWebtoonOffer(props.id, props.renderer, props.layout);
	return null;
}

const mount = async (ui: React.ReactElement) => {
	view = await render(ui);
	for (let i = 0; i < 3; i++) await flush();
};

describe("the webtoon offer", () => {
	it("calls a page more than 1.8 times as tall as wide a webtoon's", () => {
		expect(isWebtoonPage({ width: 100, height: 181 })).toBe(true);
		expect(isWebtoonPage({ width: 100, height: 180 })).toBe(false);
		expect(isWebtoonPage({ width: 1600, height: 2400 })).toBe(false);
	});

	it("offers Scroll once for a book whose page a third in is a webtoon's, read one page at a time", async () => {
		const { renderer, measure } = rendererOf((index) =>
			index === 3 ? { width: 800, height: 12000 } : { width: 800, height: 1100 },
		);
		await mount(<Probe id="toon" renderer={renderer} layout="single" />);
		expect(measure).toHaveBeenCalledWith(3);
		expect(info).toHaveBeenCalledOnce();
		const [, options] = info.mock.calls[0];
		expect(options.action.label).toBe("Use Scroll");
		options.action.onClick();
		expect(pageLayoutOf("toon")).toBe("scroll");
		view?.unmount();
		await mount(<Probe id="toon" renderer={renderer} layout="single" />);
		expect(info).toHaveBeenCalledOnce();
	});

	it("LESE-350: the offer stays until answered, comes back after a leave without an answer, and Not now ends it", async () => {
		const { renderer } = rendererOf(() => ({ width: 800, height: 12000 }));
		await mount(<Probe id="toon" renderer={renderer} layout="single" />);
		const [, first] = info.mock.calls[0];
		expect(first.duration).toBe(Number.POSITIVE_INFINITY);
		view?.unmount();
		expect(dismiss).toHaveBeenCalledWith(first.id);
		await mount(<Probe id="toon" renderer={renderer} layout="single" />);
		expect(info).toHaveBeenCalledTimes(2);
		const [, second] = info.mock.calls[1];
		expect(second.secondAction.label).toBe("Not now");
		second.secondAction.onClick();
		view?.unmount();
		await mount(<Probe id="toon" renderer={renderer} layout="single" />);
		expect(info).toHaveBeenCalledTimes(2);
		expect(pageLayoutOf("toon")).toBe("single");
	});

	it("offers nothing for a book of ordinary pages, or one already in Scroll", async () => {
		const ordinary = rendererOf(() => ({ width: 800, height: 1100 }));
		await mount(<Probe id="scan" renderer={ordinary.renderer} layout="single" />);
		const toon = rendererOf(() => ({ width: 800, height: 12000 }));
		view?.unmount();
		await mount(<Probe id="strip" renderer={toon.renderer} layout="scroll" />);
		expect(toon.measure).not.toHaveBeenCalled();
		expect(info).not.toHaveBeenCalled();
	});
});
