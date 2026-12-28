import type { AmbienceNoiseId } from "@lesefluss/core";

export const NOISE_SECONDS = 10;
const CROSSFADE_SECONDS = 0.5;

/** Brown noise sits below the ear's best range, so it needs more level to sound as loud as white. */
const RMS: Record<AmbienceNoiseId, number> = {
	"white-noise": 0.04,
	"pink-noise": 0.05,
	"brown-noise": 0.09,
};

type NextSample = () => number;

/** Paul Kellet's refined filter: white noise in, -3 dB per octave out. */
function pink(white: NextSample): NextSample {
	let [b0, b1, b2, b3, b4, b5, b6] = [0, 0, 0, 0, 0, 0, 0];
	return () => {
		const w = white();
		b0 = 0.99886 * b0 + w * 0.0555179;
		b1 = 0.99332 * b1 + w * 0.0750759;
		b2 = 0.969 * b2 + w * 0.153852;
		b3 = 0.8665 * b3 + w * 0.3104856;
		b4 = 0.55 * b4 + w * 0.5329522;
		b5 = -0.7616 * b5 - w * 0.016898;
		const sample = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
		b6 = w * 0.115926;
		return sample;
	};
}

function brown(white: NextSample): NextSample {
	let last = 0;
	return () => {
		last = (last + 0.02 * white()) / 1.02;
		return last;
	};
}

const COLOURS: Record<AmbienceNoiseId, (white: NextSample) => NextSample> = {
	"white-noise": (white) => white,
	"pink-noise": pink,
	"brown-noise": brown,
};

/** One loop of noise. Its start is faded into what followed its end, so the wrap is as smooth as the rest. */
export function noiseLoop(
	id: AmbienceNoiseId,
	sampleRate: number,
	random: () => number = Math.random,
): Float32Array<ArrayBuffer> {
	const next = COLOURS[id](() => random() * 2 - 1);
	const length = Math.round(NOISE_SECONDS * sampleRate);
	const fade = Math.round(CROSSFADE_SECONDS * sampleRate);
	const raw = Float32Array.from({ length: length + fade }, next);
	const loop = raw.slice(0, length);
	for (let i = 0; i < fade; i++) {
		const angle = (i / fade) * (Math.PI / 2);
		loop[i] = raw[i] * Math.sin(angle) + raw[length + i] * Math.cos(angle);
	}
	const level = Math.sqrt(loop.reduce((sum, s) => sum + s * s, 0) / length);
	return loop.map((s) => (s * RMS[id]) / level);
}
