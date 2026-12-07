import type { PageRotation } from "@lesefluss/core";
import { type PagePixels, pixelsOf } from "./image-page";
import type { DrawnPage } from "./page-renderer";

function rotatedCanvas(source: PagePixels, rotation: PageRotation): HTMLCanvasElement {
	const { width, height } = source;
	const canvas = document.createElement("canvas");
	const isSideways = rotation === 90 || rotation === 270;
	canvas.width = isSideways ? height : width;
	canvas.height = isSideways ? width : height;
	const ctx = canvas.getContext("2d");
	if (!ctx) throw new Error("PAGE_NO_CANVAS");
	if (rotation === 90) ctx.translate(height, 0);
	else if (rotation === 180) ctx.translate(width, height);
	else ctx.translate(0, width);
	ctx.rotate((rotation * Math.PI) / 180);
	ctx.drawImage(source.image, 0, 0, width, height);
	return canvas;
}

export function turnedOnto(source: PagePixels, drawn: DrawnPage, turn: PageRotation): DrawnPage {
	const canvas = rotatedCanvas(source, turn);
	const release = () => {
		canvas.width = canvas.height = 0;
	};
	const sharpestAt = Math.max(drawn.sharpestAt ?? Number.POSITIVE_INFINITY, 1);
	return { element: canvas, scale: drawn.scale, sharpestAt, release };
}

/** `drawn` turned clockwise onto a canvas of its own, `drawn` freed; null when it is no picture. */
export function turnedCanvas(drawn: DrawnPage, rotation: PageRotation): DrawnPage | null {
	const source = pixelsOf(drawn);
	if (!source) return null;
	try {
		return turnedOnto(source, drawn, rotation);
	} finally {
		drawn.release();
	}
}
