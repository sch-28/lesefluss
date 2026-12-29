import {
	AMBIENCE_MUSIC_IDS,
	AMBIENCE_NOISE_IDS,
	AMBIENCE_RECORDED_IDS,
	type AmbienceLayerId,
	type AmbienceMix,
	type AmbienceMusicId,
	type AmbienceNoiseId,
	ambienceLayers,
} from "@lesefluss/core";

/** Each recorded layer holds its decoded loop in memory; noise and music hold little and are exempt. */
export const MAX_RECORDED_LAYERS = 5;

/** What keeps ambience silent while it is on and a book is open. */
export type AmbienceBlock = "background" | "session-paused" | "voice";

export type AmbienceConditions = {
	isOn: boolean;
	mix: AmbienceMix;
	/** A book, or the settings page that plays the mix for a try. */
	isOpen: boolean;
	blocks: ReadonlySet<AmbienceBlock>;
};

export type LayerTarget = { id: AmbienceLayerId; volume: number };

/** `held` is silent but ready to go on; `released` frees the sounds and the audio context. */
export type AmbiencePlan = {
	mode: "playing" | "held" | "released";
	master: number;
	layers: readonly LayerTarget[];
	/** It started with the book, not by a tap, so its sounds come up slowly. */
	isGentle?: boolean;
};

const noiseIds: ReadonlySet<string> = new Set(AMBIENCE_NOISE_IDS);
export const isNoise = (id: AmbienceLayerId): id is AmbienceNoiseId => noiseIds.has(id);
const musicIds: ReadonlySet<string> = new Set(AMBIENCE_MUSIC_IDS);
export const isMusic = (id: AmbienceLayerId): id is AmbienceMusicId => musicIds.has(id);
const recordedIds: ReadonlySet<string> = new Set(AMBIENCE_RECORDED_IDS);
/** Whether a sound takes one of the MAX_RECORDED_LAYERS places. */
export const countsToCap = (id: AmbienceLayerId): boolean => recordedIds.has(id);

/** What of a mix can be heard: the sounds above zero, within the cap. */
export function audibleLayers(mix: AmbienceMix): LayerTarget[] {
	const layers = ambienceLayers(mix).filter(({ volume }) => volume > 0);
	const capped = layers.filter(({ id }) => countsToCap(id));
	const loudest = capped.sort((a, b) => b.volume - a.volume).slice(0, MAX_RECORDED_LAYERS);
	return [...loudest, ...layers.filter(({ id }) => !countsToCap(id))];
}

export function ambiencePlan({ isOn, mix, isOpen, blocks }: AmbienceConditions): AmbiencePlan {
	const layers = audibleLayers(mix);
	const isWanted = isOn && isOpen && layers.length > 0;
	// Muted by the master volume, a piano piece must not run on unheard.
	const isSilent = blocks.size > 0 || mix.master === 0;
	const mode = !isWanted ? "released" : isSilent ? "held" : "playing";
	return { mode, master: mix.master, layers };
}
