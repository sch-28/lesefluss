import type { AmbienceRecordedId } from "@lesefluss/core";
import manifest from "./sounds.json";

export type AmbienceGroup = "nature" | "places" | "noise";

/** One recorded loop. The file goes on past both loop points, so play between them. */
export interface AmbienceSound {
	id: AmbienceRecordedId;
	group: AmbienceGroup;
	file: string;
	/** Seconds into the file. */
	loopStart: number;
	loopEnd: number;
	source: {
		title: string;
		author: string;
		page: string;
		licence: string;
		download: string;
		sha256: string;
	};
}

/** Written by scripts/build-ambience-loops.mjs. */
export const AMBIENCE_SOUNDS = manifest.sounds as AmbienceSound[];

export function ambienceSoundUrl(sound: AmbienceSound): string {
	return `${import.meta.env.BASE_URL}${manifest.dir}${sound.file}`;
}
