import type { PageRotation } from "@lesefluss/core";
import type { PageRect } from "./page-content";
import type { DrawnPage, PageRenderer, PageSize } from "./page-renderer";

const isSideways = (rotation: PageRotation) => rotation === 90 || rotation === 270;

export function rotatedSize(size: PageSize, rotation: PageRotation): PageSize {
	return isSideways(rotation) ? { width: size.height, height: size.width } : size;
}

/** A box in page fractions, turned clockwise with its page. */
export function rotatedRect(rect: PageRect, rotation: PageRotation): PageRect {
	const { x, y, width, height } = rect;
	if (rotation === 90) return { x: 1 - y - height, y: x, width: height, height: width };
	if (rotation === 180) return { x: 1 - x - width, y: 1 - y - height, width, height };
	if (rotation === 270) return { x: y, y: 1 - x - width, width: height, height: width };
	return rect;
}

function rotatedCanvas(source: HTMLCanvasElement, rotation: PageRotation): HTMLCanvasElement {
	const canvas = document.createElement("canvas");
	const turned = rotatedSize({ width: source.width, height: source.height }, rotation);
	canvas.width = turned.width;
	canvas.height = turned.height;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("PAGE_NO_CANVAS");
	if (rotation === 90) ctx.translate(source.height, 0);
	else if (rotation === 180) ctx.translate(source.width, source.height);
	else ctx.translate(0, source.width);
	ctx.rotate((rotation * Math.PI) / 180);
	ctx.drawImage(source, 0, 0);
	return canvas;
}

/** A box that lays itself out (a fixed-layout text page), turned inside one of the turned shape. */
function rotatedBox(drawn: DrawnPage, rotation: PageRotation): DrawnPage {
	const inner = drawn.element;
	const outer = document.createElement("div");
	outer.style.position = "relative";
	outer.style.overflow = "hidden";
	if (inner.dataset.pictureOnly !== undefined) outer.dataset.pictureOnly = "";
	Object.assign(inner.style, {
		position: "absolute",
		left: "50%",
		top: "50%",
		transform: `translate(-50%, -50%) rotate(${rotation}deg)`,
	});
	outer.appendChild(inner);
	const fit = () => {
		const { clientWidth: width, clientHeight: height } = outer;
		const side = isSideways(rotation);
		inner.style.width = `${side ? height : width}px`;
		inner.style.height = `${side ? width : height}px`;
	};
	const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
	observer?.observe(outer);
	return {
		element: outer,
		scale: drawn.scale,
		anyScale: true,
		release: () => {
			observer?.disconnect();
			drawn.release();
		},
	};
}

async function drawRotated(
	renderer: PageRenderer,
	rotation: PageRotation,
	index: number,
	scale: number,
	signal: AbortSignal,
): Promise<DrawnPage> {
	const drawn = await renderer.draw(index, scale, signal);
	if (drawn.anyScale) return rotatedBox(drawn, rotation);
	if (!(drawn.element instanceof HTMLCanvasElement)) return drawn;
	try {
		const canvas = rotatedCanvas(drawn.element, rotation);
		const release = () => {
			canvas.width = canvas.height = 0;
		};
		return { element: canvas, scale: drawn.scale, sharpestAt: drawn.sharpestAt, release };
	} finally {
		drawn.release();
	}
}

/**
 * The same pages turned clockwise by `rotation`, for scans lying on their side:
 * sizes swap on a quarter turn, so fit and zoom work on the turned page, and its
 * links turn with it. Page numbers stay as they are. The page's text lines are
 * left out, since a mark beside a line no longer sits beside it, and on a quarter
 * turn so are the wide-page hints, since a wide page is then tall. Closing it
 * leaves `renderer` open.
 */
export function rotatedRenderer(renderer: PageRenderer, rotation: PageRotation): PageRenderer {
	if (rotation === 0) return renderer;
	return {
		pageCount: renderer.pageCount,
		direction: renderer.direction,
		coverIndex: renderer.coverIndex,
		...(!isSideways(rotation) && {
			doublePages: renderer.doublePages,
			spreadHints: renderer.spreadHints,
		}),
		outline: renderer.outline,
		isStreamed: renderer.isStreamed,
		drawsAtOnce: renderer.drawsAtOnce,
		size(index) {
			const size = renderer.size(index);
			return size && rotatedSize(size, rotation);
		},
		measure: async (index) => rotatedSize(await renderer.measure(index), rotation),
		draw: (index, scale, signal) => drawRotated(renderer, rotation, index, scale, signal),
		...(renderer.links && {
			links: async (index: number) =>
				(await renderer.links?.(index))?.map((link) => ({
					...link,
					rect: rotatedRect(link.rect, rotation),
				})) ?? [],
		}),
		close: async () => {},
	};
}
