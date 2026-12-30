// @vitest-environment node
import fs from "node:fs";
import path from "node:path";
import { AMBIENCE_RECORDED_IDS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import manifest from "../src/services/ambience/sounds.json";
import {
	ambienceVersion,
	circularCrossfade,
	limitLoop,
	measureSeam,
} from "./build-ambience-loops.mjs";

const publicDir = path.resolve(import.meta.dirname, "../public");
const file = (name) => path.join(publicDir, manifest.dir, name);

describe("the committed ambient sounds (LESE-431.1)", () => {
	it("has one loop for every recorded layer, and no other file", () => {
		expect(manifest.sounds.map((s) => s.id).sort()).toEqual([...AMBIENCE_RECORDED_IDS].sort());
		expect(fs.readdirSync(path.join(publicDir, "ambience"))).toEqual([path.basename(manifest.dir)]);
		expect(fs.readdirSync(path.join(publicDir, manifest.dir)).sort()).toEqual(
			manifest.sounds.map((s) => s.file).sort(),
		);
	});

	it("sits in a directory named after its content, so a changed sound has a new URL", () => {
		const version = ambienceVersion(manifest.sounds.map((s) => file(s.file)));
		expect(manifest.dir).toBe(`ambience/${version}/`);
	});

	it.each(manifest.sounds)("$id loops at most 60 s, inside its file", (sound) => {
		const seconds = (fs.statSync(file(sound.file)).size * 8) / 96_000;
		expect(sound.loopStart).toBeGreaterThan(0.1);
		expect(sound.loopEnd - sound.loopStart).toBeLessThanOrEqual(60);
		expect(sound.loopEnd).toBeLessThan(seconds - 0.1);
	});
});

describe("loop building", () => {
	const noise = Float32Array.from({ length: 1200 }, (_, i) => Math.sin(i * i) * 0.5);

	it("leads the loop's last sample into its first", () => {
		const loop = circularCrossfade(noise, 1000, 200);
		expect(loop).toHaveLength(1000);
		expect(loop[0]).toBeCloseTo(noise[1000], 1);
		expect(loop[999]).toBe(noise[999]);
		expect(loop[200]).toBe(noise[200]);
	});

	it("limits every peak, also around the seam, and leaves the rest alone", () => {
		const loop = new Float32Array(1000).fill(0.1);
		loop[999] = 1;
		const out = limitLoop(loop, 0.5, 20);
		expect(Math.max(...out)).toBeLessThanOrEqual(0.5001);
		expect(out[0]).toBeLessThan(0.1);
		expect(out[500]).toBeCloseTo(0.1);
	});

	it("measures a cut that clicks as a jump over the limit", () => {
		const tone = Float32Array.from({ length: 50_000 }, (_, i) => Math.sin(i / 50));
		const period = 2 * Math.PI * 50;
		const clean = measureSeam(tone, 0, Math.round(period * 150));
		expect(clean.jump).toBeLessThanOrEqual(clean.maxJump);
		const cut = measureSeam(tone, 0, Math.round(period * 150.25));
		expect(cut.jump).toBeGreaterThan(cut.maxJump);
	});
});
