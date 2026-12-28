import {
	AMBIENCE_NOISE_IDS,
	type AmbienceLayerId,
	type AmbienceMix,
	type AmbienceNoiseId,
	ambienceLayers,
} from "@lesefluss/core";

/** Each recorded layer holds its decoded loop in memory; the noise colours share one small buffer size and are exempt. */
export const MAX_RECORDED_LAYERS = 5;

/** What keeps ambience silent while it is on and a book is open. */
export type AmbienceBlock = "background" | "session-paused" | "voice";

export type AmbienceConditions = {
	isOn: boolean;
	mix: AmbienceMix;
	isReaderOpen: boolean;
	blocks: ReadonlySet<AmbienceBlock>;
};

export type LayerTarget = { id: AmbienceLayerId; volume: number };

/** `held` is silent but ready to go on; `released` frees the sounds and the audio context. */
export type AmbiencePlan = {
	mode: "playing" | "held" | "released";
	master: number;
	layers: readonly LayerTarget[];
};

const noiseIds: ReadonlySet<string> = new Set(AMBIENCE_NOISE_IDS);
export const isNoise = (id: AmbienceLayerId): id is AmbienceNoiseId => noiseIds.has(id);

/** What of a mix can be heard: the sounds above zero, within the cap. */
export function audibleLayers(mix: AmbienceMix): LayerTarget[] {
	const layers = ambienceLayers(mix).filter(({ volume }) => volume > 0);
	const recorded = layers.filter(({ id }) => !isNoise(id));
	const loudest = recorded.sort((a, b) => b.volume - a.volume).slice(0, MAX_RECORDED_LAYERS);
	return [...loudest, ...layers.filter(({ id }) => isNoise(id))];
}

export function ambiencePlan({
	isOn,
	mix,
	isReaderOpen,
	blocks,
}: AmbienceConditions): AmbiencePlan {
	const layers = audibleLayers(mix);
	const isWanted = isOn && isReaderOpen && layers.length > 0;
	const mode = !isWanted ? "released" : blocks.size > 0 ? "held" : "playing";
	return { mode, master: mix.master, layers };
}
