import type { AmbienceMix } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { type AmbienceBlock, ambiencePlan } from "../plan";

const mix: AmbienceMix = { master: 0.4, layers: { rain: 0.5, cafe: 0.2 } };
const plan = (over: Partial<Parameters<typeof ambiencePlan>[0]> = {}) =>
	ambiencePlan({ isOn: true, mix, isReaderOpen: true, blocks: new Set(), ...over });

describe("ambiencePlan", () => {
	it("plays the mix while on, in an open book, with nothing in the way", () => {
		expect(plan()).toEqual({
			mode: "playing",
			master: 0.4,
			layers: [
				{ id: "rain", volume: 0.5 },
				{ id: "cafe", volume: 0.2 },
			],
		});
	});

	it.each<AmbienceBlock>(["background", "session-paused", "voice"])("is held by %s", (block) => {
		expect(plan({ blocks: new Set([block]) }).mode).toBe("held");
	});

	it("is held with the master volume at 0", () => {
		expect(plan({ mix: { ...mix, master: 0 } }).mode).toBe("held");
		expect(plan({ mix: { ...mix, master: 0 }, isOn: false }).mode).toBe("released");
	});

	it("is released when off, with no book open, or with nothing audible in the mix", () => {
		expect(plan({ isOn: false }).mode).toBe("released");
		expect(plan({ isReaderOpen: false }).mode).toBe("released");
		expect(plan({ mix: { master: 1, layers: {} } }).mode).toBe("released");
		expect(plan({ mix: { master: 1, layers: { rain: 0, "from-the-future": 1 } } }).mode).toBe(
			"released",
		);
	});

	it("keeps the five loudest recordings of a bigger mix, every noise and the piano", () => {
		const layers = {
			rain: 0.1,
			thunder: 0.9,
			wind: 0.8,
			waves: 0.7,
			stream: 0.6,
			birds: 0.5,
			"white-noise": 0.05,
			"brown-noise": 0.05,
			piano: 0.01,
		};
		expect(plan({ mix: { master: 1, layers } }).layers.map((l) => l.id)).toEqual([
			"thunder",
			"wind",
			"waves",
			"stream",
			"birds",
			"white-noise",
			"brown-noise",
			"piano",
		]);
	});
});
