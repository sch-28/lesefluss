import type { AmbienceLayerId, AmbienceMix } from "@lesefluss/core";
import {
	Anchor,
	AudioWaveform,
	CloudLightning,
	CloudRain,
	Coffee,
	Droplets,
	Feather,
	Flame,
	type LucideIcon,
	Moon,
	Piano,
	TrainFront,
	TreePine,
	Waves,
	Wind,
} from "lucide-react";
import { isMusic } from "@/services/ambience/plan";

type SoundLook = {
	name: string;
	/** Where its group's title already says "Noise". */
	chipName?: string;
	icon: LucideIcon;
};

export const SOUND_LOOKS: Record<AmbienceLayerId, SoundLook> = {
	rain: { name: "Rain", icon: CloudRain },
	thunder: { name: "Thunder", icon: CloudLightning },
	fire: { name: "Fire", icon: Flame },
	wind: { name: "Wind", icon: Wind },
	waves: { name: "Waves", icon: Waves },
	stream: { name: "Stream", icon: Droplets },
	birds: { name: "Birds", icon: Feather },
	rainforest: { name: "Rainforest", icon: TreePine },
	crickets: { name: "Crickets", icon: Moon },
	underwater: { name: "Underwater", icon: Anchor },
	cafe: { name: "Café", icon: Coffee },
	train: { name: "Train", icon: TrainFront },
	"white-noise": { name: "White noise", chipName: "White", icon: AudioWaveform },
	"pink-noise": { name: "Pink noise", chipName: "Pink", icon: AudioWaveform },
	"brown-noise": { name: "Brown noise", chipName: "Brown", icon: AudioWaveform },
	piano: { name: "Piano", icon: Piano },
};

export const SOUND_GROUPS: { title: string; ids: AmbienceLayerId[] }[] = [
	{
		title: "Nature",
		ids: [
			"rain",
			"thunder",
			"fire",
			"wind",
			"waves",
			"stream",
			"birds",
			"rainforest",
			"crickets",
			"underwater",
		],
	},
	{ title: "Places", ids: ["cafe", "train"] },
	{ title: "Noise", ids: ["white-noise", "pink-noise", "brown-noise"] },
];

type StarterMix = { name: string; layers: Partial<Record<AmbienceLayerId, number>> };

export const STARTER_MIXES: StarterMix[] = [
	{ name: "Rainy café", layers: { rain: 0.55, cafe: 0.35 } },
	{ name: "Campfire", layers: { fire: 0.7, crickets: 0.3, wind: 0.2 } },
	{ name: "Forest morning", layers: { birds: 0.45, stream: 0.5, rainforest: 0.3 } },
	{ name: "Deep focus", layers: { "brown-noise": 0.6 } },
];

const isMusicKey = (id: string) => isMusic(id as AmbienceLayerId);

const isEqual = (a: AmbienceMix["layers"], b: AmbienceMix["layers"]) => {
	const ids = Object.keys(a);
	return ids.length === Object.keys(b).length && ids.every((id) => a[id] === b[id]);
};

const pick = (layers: AmbienceMix["layers"], isWanted: (id: string) => boolean) =>
	Object.fromEntries(Object.entries(layers).filter(([id]) => isWanted(id)));

/** A starter mix keeps the piano as it is, on or off, so it plays no part here. */
export function isSameLayers(a: AmbienceMix["layers"], b: AmbienceMix["layers"]): boolean {
	const others = (layers: AmbienceMix["layers"]) => pick(layers, (id) => !isMusicKey(id));
	return isEqual(others(a), others(b));
}

export const isSameMix = (a: AmbienceMix, b: AmbienceMix): boolean =>
	a.master === b.master && isEqual(a.layers, b.layers);

/** The mix a starter mix's tap gives: the volume and the piano stay. */
export const withStarter = (mix: AmbienceMix, starter: StarterMix): AmbienceMix => ({
	...mix,
	layers: { ...pick(mix.layers, isMusicKey), ...starter.layers },
});

type Layers = readonly { id: AmbienceLayerId; volume: number }[];

const namesByVolume = (layers: Layers) =>
	[...layers].sort((a, b) => b.volume - a.volume).map(({ id }) => SOUND_LOOKS[id].name);

/** Loudest first: "Rain · Café", or "Rain +2" where the names would run long. */
export function mixLabel(layers: Layers): string {
	const names = namesByVolume(layers);
	return names.length > 2 ? `${names[0]} +${names.length - 1}` : names.join(" · ");
}

/** What a mix is called until the user names it: its two loudest sounds. */
export function suggestedMixName(layers: Layers): string {
	return namesByVolume(layers).slice(0, 2).join(" · ");
}
