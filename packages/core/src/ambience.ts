import { z } from "zod";
import { cleanThemeName } from "./theme-file";

/** Sounds played from a recording; the app ships one loop per id. */
export const AMBIENCE_RECORDED_IDS = [
	"rain",
	"thunder",
	"wind",
	"waves",
	"stream",
	"birds",
	"crickets",
	"rainforest",
	"underwater",
	"fire",
	"cafe",
	"train",
] as const;
export type AmbienceRecordedId = (typeof AMBIENCE_RECORDED_IDS)[number];

/** Sounds generated at run time. */
export const AMBIENCE_NOISE_IDS = ["white-noise", "pink-noise", "brown-noise"] as const;
export type AmbienceNoiseId = (typeof AMBIENCE_NOISE_IDS)[number];

/** Music played from pieces the reader downloads; a piece is streamed, so it is not held in memory like a loop. */
export const AMBIENCE_MUSIC_IDS = ["piano"] as const;
export type AmbienceMusicId = (typeof AMBIENCE_MUSIC_IDS)[number];

export type AmbienceLayerId = AmbienceRecordedId | AmbienceNoiseId | AmbienceMusicId;
export const AMBIENCE_LAYER_IDS: readonly AmbienceLayerId[] = [
	...AMBIENCE_RECORDED_IDS,
	...AMBIENCE_NOISE_IDS,
	...AMBIENCE_MUSIC_IDS,
];

/** Together they keep every serialized mix under AMBIENCE_MIX_MAX_CHARS. */
export const AMBIENCE_MAX_LAYERS = 32;
export const AMBIENCE_MIX_MAX_CHARS = 2000;
const LAYER_ID_REGEX = /^[a-z0-9-]{1,32}$/;

/**
 * Volumes run from 0 to 1. `layers` may name sounds only a newer version knows: read the playable
 * ones with `ambienceLayers`, and hand the whole object back when saving so the others survive.
 */
export type AmbienceMix = { master: number; layers: Readonly<Record<string, number>> };

export const DEFAULT_AMBIENCE_MIX: AmbienceMix = { master: 0.5, layers: {} };

const knownIds: ReadonlySet<string> = new Set(AMBIENCE_LAYER_IDS);

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Two decimals: finer than a slider step, and it bounds the length of a stored mix. */
function volume(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	return Math.round(Math.min(1, Math.max(0, value)) * 100) / 100;
}

function cleanLayers(layers: Readonly<Record<string, unknown>>): Record<string, number> {
	const entries = Object.entries(layers).flatMap(([id, value]): [string, number][] => {
		const level = volume(value);
		return level !== null && LAYER_ID_REGEX.test(id) ? [[id, level]] : [];
	});
	const known = entries.filter(([id]) => knownIds.has(id));
	const unknown = entries.filter(([id]) => !knownIds.has(id));
	return Object.fromEntries([...known, ...unknown].slice(0, AMBIENCE_MAX_LAYERS));
}

function readMix(json: string): Record<string, unknown> | null {
	if (json.length > AMBIENCE_MIX_MAX_CHARS) return null;
	try {
		const parsed: unknown = JSON.parse(json);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

/** Reads a stored mix. Null is a mix never set; anything unreadable falls back to the default. */
export function parseAmbienceMix(json: string | null | undefined): AmbienceMix {
	const stored = json ? readMix(json) : null;
	if (!stored) return DEFAULT_AMBIENCE_MIX;
	return {
		master: volume(stored.master) ?? DEFAULT_AMBIENCE_MIX.master,
		layers: isRecord(stored.layers) ? cleanLayers(stored.layers) : {},
	};
}

export function serializeAmbienceMix(mix: AmbienceMix): string {
	return JSON.stringify({
		master: volume(mix.master) ?? DEFAULT_AMBIENCE_MIX.master,
		layers: cleanLayers(mix.layers),
	});
}

/** The layers this version can play. */
export function ambienceLayers(mix: AmbienceMix): { id: AmbienceLayerId; volume: number }[] {
	return AMBIENCE_LAYER_IDS.flatMap((id) => {
		const level: number | undefined = mix.layers[id];
		return level === undefined ? [] : [{ id, volume: level }];
	});
}

/** The mix with one layer set to a volume, or taken out with null. */
export function withAmbienceLayer(
	mix: AmbienceMix,
	id: AmbienceLayerId,
	level: number | null,
): AmbienceMix {
	const { [id]: _, ...rest } = mix.layers;
	return { ...mix, layers: level === null ? rest : { ...rest, [id]: level } };
}

/**
 * Whether a value may be synced as a mix. Shape and size only: a server older than the app must
 * still store layers it has never heard of.
 */
export function isAmbienceMixJson(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const mix = readMix(value);
	return (
		mix !== null &&
		typeof mix.master === "number" &&
		isRecord(mix.layers) &&
		Object.keys(mix.layers).length <= AMBIENCE_MAX_LAYERS
	);
}

export const SAVED_MIX_NAME_MAX = 40;
/** How many saved mixes one user keeps. */
export const SAVED_MIX_LIMIT = 30;

export const cleanMixName = cleanThemeName;
export const savedMixNameSchema = z
	.string()
	.transform(cleanMixName)
	.pipe(z.string().min(1).max(SAVED_MIX_NAME_MAX));
