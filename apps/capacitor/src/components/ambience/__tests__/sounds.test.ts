import { AMBIENCE_NOISE_IDS, AMBIENCE_RECORDED_IDS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { MAX_RECORDED_LAYERS } from "@/services/ambience/plan";
import { AMBIENCE_SOUNDS } from "@/services/ambience/sounds";
import {
	isSameMix,
	isStarter,
	mixLabel,
	SOUND_GROUPS,
	STARTER_MIXES,
	suggestedMixName,
	withStarter,
} from "../sounds";

describe("ambience sounds", () => {
	it("lists every sound but the piano once, in the group its recording has", () => {
		const ids = [...AMBIENCE_RECORDED_IDS, ...AMBIENCE_NOISE_IDS];
		expect(SOUND_GROUPS.flatMap((g) => g.ids).sort()).toEqual(ids.sort());
		for (const sound of AMBIENCE_SOUNDS) {
			const group = SOUND_GROUPS.find((g) => g.ids.includes(sound.id));
			expect(group?.title.toLowerCase()).toBe(sound.group);
		}
	});

	it("starter mixes stay under the cap", () => {
		for (const { layers } of STARTER_MIXES)
			expect(Object.keys(layers).length).toBeLessThanOrEqual(MAX_RECORDED_LAYERS);
	});

	it("a starter mix keeps the piano and the volume, and matches only while nothing plays on top", () => {
		const [starter] = STARTER_MIXES;
		const before = { master: 0.8, layers: { train: 0.4, piano: 0.3 } };
		const after = withStarter(before, starter);
		expect(after).toEqual({ master: 0.8, layers: { ...starter.layers, piano: 0.3 } });
		expect(isStarter(after, starter)).toBe(false);
		expect(isStarter({ master: 0.8, layers: { ...starter.layers } }, starter)).toBe(true);
		expect(isStarter(before, starter)).toBe(false);
		expect(withStarter({ master: 0.8, layers: { train: 0.4 } }, starter).layers).toEqual(
			starter.layers,
		);
	});

	it("a saved mix matches only with the same piano and volume", () => {
		const saved = { master: 0.5, layers: { rain: 0.5, piano: 0.5 } };
		expect(isSameMix(saved, { master: 0.5, layers: { piano: 0.5, rain: 0.5 } })).toBe(true);
		expect(isSameMix(saved, { master: 0.5, layers: { rain: 0.5 } })).toBe(false);
		expect(isSameMix(saved, { ...saved, layers: { rain: 0.5, piano: 0.4 } })).toBe(false);
		expect(isSameMix(saved, { ...saved, master: 0.6 })).toBe(false);
	});

	it("shortens a long mix", () => {
		expect(
			mixLabel([
				{ id: "rain", volume: 0.5 },
				{ id: "cafe", volume: 0.5 },
			]),
		).toBe("Rain · Café");
	});

	it("names the loudest sounds first", () => {
		const campfire = [
			{ id: "wind", volume: 0.2 },
			{ id: "crickets", volume: 0.3 },
			{ id: "fire", volume: 0.7 },
		] as const;
		expect(mixLabel(campfire)).toBe("Fire +2");
		expect(suggestedMixName(campfire)).toBe("Fire · Crickets");
	});
});
