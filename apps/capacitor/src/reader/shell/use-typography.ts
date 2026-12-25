import { type RefObject, useLayoutEffect, useRef } from "react";
import { effectiveTextAlign, type useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { hyphenationLang } from "@/pages/reader/hyphenation-lang";
import { useBookFormatting } from "@/services/book-formatting";
import { applyTypography, type Typography } from "../dom/typography";
import { scrollColumnPx } from "../layouts/reader-geometry";

type Appearance = ReturnType<typeof useAppearanceSettings>;

/**
 * The reader's text settings on the host, applied before the first layout
 * measures it; every later change relayouts, which re-shows the kept word.
 */
export function useTypography(
	hostRef: RefObject<HTMLElement | null>,
	appearance: Appearance,
	font: { stack: string | undefined; isBold: boolean },
	language: string | null | undefined,
	relayout: () => void,
): void {
	const formatting = useBookFormatting();
	const relayoutRef = useRef(relayout);
	relayoutRef.current = relayout;
	const { fontSize, lineSpacing, margin, letterSpacing, wordSpacing, paragraphSpacing, textWidth } =
		appearance;
	const base: Omit<Typography, "isJustified" | "columnPx"> = {
		fontFamily: font.stack,
		fontSizePx: fontSize,
		lineHeight: lineSpacing,
		isBold: font.isBold,
		letterSpacing,
		wordSpacing,
		paragraphSpacing,
		marginPx: margin,
		lang: hyphenationLang(language),
		formatting,
		hyphenation: appearance.hyphenation,
	};
	const key = JSON.stringify({ ...base, textWidth });
	const align = appearance.textAlign;

	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` is `base` and `textWidth`, by value
	useLayoutEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		let applied: string | null = null;
		const isJustifiedAt = (width: number, columnPx: number) =>
			effectiveTextAlign(align, Math.min(width, columnPx) - 2 * margin, fontSize, letterSpacing) ===
			"justify";
		const apply = () => {
			const width = host.clientWidth;
			const columnPx = scrollColumnPx(width, fontSize, margin, textWidth);
			const isJustified = isJustifiedAt(width, columnPx);
			const next = `${columnPx}/${isJustified}`;
			if (next === applied) return;
			const first = applied === null;
			applied = next;
			applyTypography(host, { ...base, columnPx, isJustified });
			if (!first) relayoutRef.current();
		};
		apply();
		relayoutRef.current();
		const resize = new ResizeObserver(apply);
		resize.observe(host);
		return () => resize.disconnect();
	}, [key, align, hostRef]);
}
