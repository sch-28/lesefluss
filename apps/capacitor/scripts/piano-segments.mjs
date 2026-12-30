// Writes a piano piece as segments the app decodes one at a time (LESE-435.1): each a complete MP3
// that goes on for a margin on both sides, joined into one file.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodeMp3, RATE } from "./build-ambience-loops.mjs";

/** Mirrored in src/services/ambience/piece-player.ts. */
export const SEGMENT_SECONDS = 30;
export const MARGIN_SECONDS = 0.25;
/** A shorter rest stays with the segment before it: it would leave no room for the fades. */
const MIN_LAST_SECONDS = 1;

/** Beyond the piece's own start and end the margin is silence. */
export function cutSegments(samples) {
	const length = SEGMENT_SECONDS * RATE;
	const margin = MARGIN_SECONDS * RATE;
	const count = Math.max(1, Math.ceil((samples.length - MIN_LAST_SECONDS * RATE) / length));
	return Array.from({ length: count }, (_, i) => {
		const start = i * length;
		const end = i === count - 1 ? samples.length : start + length;
		const segment = new Float32Array(end - start + 2 * margin);
		const from = Math.max(0, start - margin);
		segment.set(samples.subarray(from, end + margin), from - (start - margin));
		return segment;
	});
}

function encodeSegment(segment) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "piano-"));
	try {
		const file = path.join(dir, "segment.mp3");
		encodeMp3(segment, file);
		return fs.readFileSync(file);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
}

/** `segments` are the byte ranges in `data`; `samples` are mono at RATE. */
export function buildPiece(samples, encode = encodeSegment) {
	const files = cutSegments(samples).map(encode);
	let offset = 0;
	const segments = files.map(({ length }) => {
		const range = { offset, bytes: length };
		offset += length;
		return range;
	});
	return { data: Buffer.concat(files), seconds: samples.length / RATE, segments };
}
