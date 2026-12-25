import { abortError } from "./comic-draw";
import { contentOfDrawn } from "./content-box";
import type { PageRect } from "./page-content";
import type { DrawnArea, DrawnPage, PageRenderer, PageSize } from "./page-renderer";

/** The long side of the copy a page's border is found on, in px. */
const PROBE_SIDE = 320;

const croppedSize = (size: PageSize, crop: PageRect | null): PageSize =>
	crop ? { width: size.width * crop.width, height: size.height * crop.height } : size;

/** `area` of the cropped page, as fractions of the whole page. */
const wholeRect = (area: PageRect, crop: PageRect): PageRect => ({
	x: crop.x + area.x * crop.width,
	y: crop.y + area.y * crop.height,
	width: area.width * crop.width,
	height: area.height * crop.height,
});

/** `area` of the whole page, as fractions of the cropped page. */
const croppedRect = (area: PageRect, crop: PageRect): PageRect => ({
	x: (area.x - crop.x) / crop.width,
	y: (area.y - crop.y) / crop.height,
	width: area.width / crop.width,
	height: area.height / crop.height,
});

const cropped = new WeakMap<PageRenderer, PageRenderer>();

/**
 * The same pages with their empty borders trimmed (`Crop margins`), each page measured from a
 * small copy of it. Size, draws and zoom work on the trimmed page; links and text lines stay
 * fractions of the whole page, which `cropOf` places. Page numbers stay as they are, and the
 * file is never changed. One per renderer, so a page's border is found once.
 */
export function croppedRenderer(
	renderer: PageRenderer,
	isOn: boolean,
	contentOf: (drawn: DrawnPage) => PageRect | null = contentOfDrawn,
): PageRenderer {
	if (!isOn) return renderer;
	const known = cropped.get(renderer);
	if (known) return known;
	const crops = new Map<number, PageRect | null>();
	const finding = new Map<number, Promise<PageRect | null>>();

	// The probe runs to its end even when the caller stops waiting: it is small, and every later
	// measure and draw of the page needs it.
	const find = (index: number, size: PageSize) => {
		const running = finding.get(index);
		if (running) return running;
		const scale = PROBE_SIDE / Math.max(size.width, size.height, 1);
		const settled = renderer
			.draw(index, scale, new AbortController().signal)
			.then(
				(drawn) => {
					try {
						return contentOf(drawn);
					} finally {
						drawn.release();
					}
				},
				() => null,
			)
			.then((crop) => {
				crops.set(index, crop);
				finding.delete(index);
				return crop;
			});
		finding.set(index, settled);
		return settled;
	};

	const cropAt = async (index: number, signal?: AbortSignal) => {
		if (crops.has(index)) return crops.get(index) ?? null;
		const crop = await find(index, await renderer.measure(index, signal));
		if (signal?.aborted) throw abortError();
		return crop;
	};

	const drawCropped = async (
		index: number,
		scale: number,
		signal: AbortSignal,
	): Promise<DrawnPage> => {
		const crop = await cropAt(index, signal);
		const drawn = crop && (await renderer.drawArea?.(index, scale, crop, signal));
		if (!drawn || !crop) return renderer.draw(index, scale, signal);
		const { area: _, ...page } = drawn;
		return page;
	};

	const wrapped: PageRenderer = {
		...renderer,
		// Every measure draws the page, so a strip measures only the pages near the view.
		isStreamed: true,
		size(index) {
			const size = renderer.size(index);
			if (!size || !crops.has(index)) return null;
			return croppedSize(size, crops.get(index) ?? null);
		},
		measure: async (index, signal) => {
			const crop = await cropAt(index, signal);
			return croppedSize(await renderer.measure(index, signal), crop);
		},
		cropOf: (index) => crops.get(index) ?? null,
		draw: drawCropped,
		...(renderer.drawArea && {
			drawArea: async (index: number, scale: number, area: PageRect, signal: AbortSignal) => {
				const crop = await cropAt(index, signal);
				const drawn = await renderer.drawArea?.(
					index,
					scale,
					crop ? wholeRect(area, crop) : area,
					signal,
				);
				if (!drawn || !crop) return drawn ?? null;
				return { ...drawn, area: croppedRect(drawn.area, crop) } satisfies DrawnArea;
			},
		}),
		close: async () => {},
	};
	cropped.set(renderer, wrapped);
	return wrapped;
}
