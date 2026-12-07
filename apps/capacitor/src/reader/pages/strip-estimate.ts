import type { Sizes } from "./strip-measure";

/**
 * How tall a page not measured yet stands per px of width: the middle of the
 * measured pages' shapes, so an odd page such as a wide cover or a spread does
 * not set it for the whole strip; null before any page is measured.
 */
export function estimatedAspect(sizes: Sizes): number | null {
	const aspects: number[] = [];
	for (const size of sizes) if (size && size.width > 0) aspects.push(size.height / size.width);
	if (aspects.length === 0) return null;
	aspects.sort((a, b) => a - b);
	return aspects[aspects.length >> 1];
}
