import { AMBIENCE_NOISE_IDS, AMBIENCE_RECORDED_IDS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { MAX_RECORDED_LAYERS } from "@/services/ambience/plan";
import { AMBIENCE_SOUNDS } from "@/services/ambience/sounds";
import { mixLabel, SOUND_GROUPS, STARTER_MIXES, suggestedMixName } from "../sounds";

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
