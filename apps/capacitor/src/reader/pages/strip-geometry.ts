/** Where a y in the strip falls: the page, and how far down it as a fraction in [0, 1). */
export type StripPlace = { page: number; fraction: number };

/** The pages one under another with no gap, each at its height in CSS px. */
export type StripGeometry = { tops: readonly number[]; heights: readonly number[]; total: number };

export function stripGeometry(heights: readonly number[]): StripGeometry {
	const tops: number[] = [];
	let total = 0;
	for (const height of heights) {
		tops.push(total);
		total += height;
	}
	return { tops, heights, total };
}

export function placeAt({ tops, heights }: StripGeometry, y: number): StripPlace {
	let low = 0;
	let high = tops.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if (tops[mid] <= y) low = mid;
		else high = mid - 1;
	}
	const height = heights[low] ?? 0;
	const fraction = height > 0 ? (y - tops[low]) / height : 0;
	return { page: low, fraction: Math.min(Math.max(fraction, 0), 1 - Number.EPSILON) };
}

export const yOf = ({ tops, heights }: StripGeometry, { page, fraction }: StripPlace) =>
	(tops[page] ?? 0) + (heights[page] ?? 0) * fraction;
