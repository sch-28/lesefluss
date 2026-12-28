import { AMBIENCE_NOISE_IDS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { NOISE_SECONDS, noiseLoop } from "../noise";

const RATE = 8000;
/** mulberry32 */
function seeded(seed: number) {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let t = Math.imul(state ^ (state >>> 15), 1 | state);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const steps = (loop: Float32Array) => loop.slice(1).map((s, i) => Math.abs(s - loop[i]));

describe("noiseLoop", () => {
	it.each(AMBIENCE_NOISE_IDS)("%s is a quiet loop with no jump where it wraps", (id) => {
		const loop = noiseLoop(id, RATE, seeded(7));
		expect(loop.length).toBe(NOISE_SECONDS * RATE);
		const peak = loop.reduce((max, s) => Math.max(max, Math.abs(s)), 0);
		expect(peak).toBeGreaterThan(0.02);
		expect(peak).toBeLessThan(0.6);
		const largestStep = steps(loop).reduce((max, s) => Math.max(max, s), 0);
		expect(Math.abs(loop[0] - loop[loop.length - 1])).toBeLessThanOrEqual(largestStep);
	});

	it("gets darker from white over pink to brown", () => {
		const roughness = AMBIENCE_NOISE_IDS.map((id) => {
			const loop = noiseLoop(id, RATE, seeded(3));
			const energy = (a: Float32Array) => a.reduce((sum, s) => sum + s * s, 0) / a.length;
			return energy(steps(loop)) / energy(loop);
		});
		expect(roughness[0]).toBeGreaterThan(roughness[1] * 2);
		expect(roughness[1]).toBeGreaterThan(roughness[2] * 2);
	});
});
