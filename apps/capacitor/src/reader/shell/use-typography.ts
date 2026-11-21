import { type RefObject, useLayoutEffect, useRef } from "react";
import { effectiveTextAlign, type useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { readerColumnWidthPx } from "@/pages/reader/column-width";
import { hyphenationLang } from "@/pages/reader/hyphenation-lang";
import { useBookFormatting } from "@/services/book-formatting";
import { applyTypography, type Typography } from "../dom/typography";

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
	const { fontSize, lineSpacing, margin, letterSpacing, wordSpacing, paragraphSpacing } =
		appearance;
	const columnPx = readerColumnWidthPx(fontSize, margin);
	const base: Omit<Typography, "isJustified"> = {
		fontFamily: font.stack,
		fontSizePx: fontSize,
		lineHeight: lineSpacing,
		isBold: font.isBold,
		letterSpacing,
		wordSpacing,
		paragraphSpacing,
		columnPx,
		marginPx: margin,
		lang: hyphenationLang(language),
		formatting,
	};
	const key = JSON.stringify(base);
	const align = appearance.textAlign;

	// biome-ignore lint/correctness/useExhaustiveDependencies: `key` is `base`, by value
	useLayoutEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const isJustifiedAt = (width: number) =>
			effectiveTextAlign(align, Math.min(width, columnPx) - 2 * margin, fontSize, letterSpacing) ===
			"justify";
		let applied: boolean | null = null;
		const apply = () => {
			const isJustified = isJustifiedAt(host.clientWidth);
			if (isJustified === applied) return;
			const first = applied === null;
			applied = isJustified;
			applyTypography(host, { ...base, isJustified });
			if (!first) relayoutRef.current();
		};
		apply();
		relayoutRef.current();
		const resize = new ResizeObserver(apply);
		resize.observe(host);
		return () => resize.disconnect();
	}, [key, align, hostRef]);
}
