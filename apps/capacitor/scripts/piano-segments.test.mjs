// @vitest-environment node
import { describe, expect, it } from "vitest";
import { MARGIN_SECONDS, SEGMENT_SECONDS } from "../src/services/ambience/piece-player";
import { RATE } from "./build-ambience-loops.mjs";
import * as format from "./piano-segments.mjs";

const { buildPiece, cutSegments } = format;
const ramp = (seconds) =>
	Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => i + 1);
const margin = MARGIN_SECONDS * RATE;
const length = SEGMENT_SECONDS * RATE;

describe("piano segments (LESE-435.1)", () => {
	it("cuts what the player expects", () => {
		expect(format.SEGMENT_SECONDS).toBe(SEGMENT_SECONDS);
		expect(format.MARGIN_SECONDS).toBe(MARGIN_SECONDS);
	});

	it("gives every segment the audio around it, and silence around the piece", () => {
		const samples = ramp(65);
		const [a, b, c] = cutSegments(samples);
		expect([a, b, c].map((s) => s.length)).toEqual([
			length + 2 * margin,
			length + 2 * margin,
			5 * RATE + 2 * margin,
		]);
		expect([a[margin - 1], a[margin], a.at(-1)]).toEqual([0, 1, length + margin]);
		expect([b[0], b[margin]]).toEqual([length - margin + 1, length + 1]);
		expect([c.at(-margin - 1), c.at(-margin)]).toEqual([samples.length, 0]);
	});

	it("keeps a rest too short to fade with the segment before", () => {
		expect(cutSegments(ramp(60))).toHaveLength(2);
		const [, rest] = cutSegments(ramp(60.5));
		expect(rest).toHaveLength(30.5 * RATE + 2 * margin);
		expect(cutSegments(ramp(61.5))).toHaveLength(3);
		expect(cutSegments(ramp(0.5))).toHaveLength(1);
	});

	it("names each segment's bytes in the joined file", () => {
		const { data, seconds, segments } = buildPiece(ramp(65), (s) =>
			Buffer.from(`<${s.length} samples>`),
		);
		expect(seconds).toBe(65);
		expect(
			segments.map(({ offset, bytes }) => String(data.subarray(offset, offset + bytes))),
		).toEqual([
			`<${length + 2 * margin} samples>`,
			`<${length + 2 * margin} samples>`,
			`<${5 * RATE + 2 * margin} samples>`,
		]);
	});
});
