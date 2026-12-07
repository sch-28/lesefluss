import type { PageSize } from "../page-renderer";
import type { spreadSize } from "./spread-plan";

/** Where one shown page sits in the fitted frame, in CSS px at 100 %. */
export type ShownPart = { index: number; x: number; width: number; height: number };

/**
 * The shown pages laid into the `fitted` frame: at the spread's fitted `scale`,
 * or, before they are measured (a failed page), as equal shares of the frame.
 */
export function shownParts(
	shown: readonly number[],
	fitted: PageSize | null,
	measured: { spread: ReturnType<typeof spreadSize>; scale: number } | null,
): ShownPart[] {
	if (!fitted) return [];
	if (measured)
		return measured.spread.parts.map((part, i) => ({
			index: shown[i],
			x: part.x * measured.scale,
			width: part.width * measured.scale,
			height: part.height * measured.scale,
		}));
	const width = fitted.width / shown.length;
	return shown.map((index, i) => ({ index, x: width * i, width, height: fitted.height }));
}
