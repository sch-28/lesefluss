import type { PageRotation } from "@lesefluss/core";
import type { DrawnPage } from "./page-renderer";

function rotatedCanvas(source: HTMLCanvasElement, rotation: PageRotation): HTMLCanvasElement {
	const canvas = document.createElement("canvas");
	const isSideways = rotation === 90 || rotation === 270;
	canvas.width = isSideways ? source.height : source.width;
	canvas.height = isSideways ? source.width : source.height;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("PAGE_NO_CANVAS");
	if (rotation === 90) ctx.translate(source.height, 0);
	else if (rotation === 180) ctx.translate(source.width, source.height);
	else ctx.translate(0, source.width);
	ctx.rotate((rotation * Math.PI) / 180);
	ctx.drawImage(source, 0, 0);
	return canvas;
}

/** `drawn` turned clockwise onto a canvas of its own, `drawn` freed; null when it is no canvas. */
export function turnedCanvas(drawn: DrawnPage, rotation: PageRotation): DrawnPage | null {
	if (!(drawn.element instanceof HTMLCanvasElement)) return null;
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
