type Rgb = [r: number, g: number, b: number];
type Lab = [l: number, a: number, b: number];

const BLACK = "#000000";
const WHITE = "#ffffff";

export function hexToRgb(hex: string): Rgb {
	return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

export function rgbToHex([r, g, b]: Rgb): string {
	const part = (c: number) =>
		Math.round(Math.min(255, Math.max(0, c)))
			.toString(16)
			.padStart(2, "0");
	return `#${part(r)}${part(g)}${part(b)}`;
}

function toLinear(c: number): number {
	const s = c / 255;
	return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function fromLinear(c: number): number {
	const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
	return s * 255;
}

/** WCAG 2.x relative luminance. */
export function luminance(hex: string): number {
	const [r, g, b] = hexToRgb(hex).map(toLinear);
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

function toOklab(hex: string): Lab {
	const [r, g, b] = hexToRgb(hex).map(toLinear);
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
	];
}

function fromOklab([L, A, B]: Lab): string {
	const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
	const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
	const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
	const linear: Rgb = [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
	return rgbToHex(linear.map((c) => fromLinear(Math.min(1, Math.max(0, c)))) as Rgb);
}

/** `from` moved `amount` (0 to 1) of the way to `to`, mixed in OKLab so the steps look even. */
export function mix(from: string, to: string, amount: number): string {
	const a = toOklab(from);
	const b = toOklab(to);
	return fromOklab([0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * amount) as Lab);
}

/**
 * `color` darkened or lightened, away from `against`, just far enough to reach `target`
 * contrast with it; black or white when even that cannot.
 */
export function withContrast(color: string, against: string, target: number): string {
	if (contrastRatio(color, against) >= target) return color;
	const pole = contrastRatio(BLACK, against) >= contrastRatio(WHITE, against) ? BLACK : WHITE;
	for (let step = 1; step <= 20; step++) {
		const candidate = mix(color, pole, step / 20);
		if (contrastRatio(candidate, against) >= target) return candidate;
	}
	return pole;
}

/** Whichever of the two reads better on `background`. */
export function betterOn(background: string, a: string, b: string): string {
	return contrastRatio(a, background) >= contrastRatio(b, background) ? a : b;
}

export function withAlpha(hex: string, alpha: number): string {
	const [r, g, b] = hexToRgb(hex);
	return `rgb(${r} ${g} ${b} / ${alpha})`;
}
