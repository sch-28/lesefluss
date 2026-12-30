/** How much of the book's own layout hints show; the user's font and size always win. */
export type BookFormatting = "full" | "reduced" | "off";

export type Typography = {
	/** A CSS font-family stack; undefined inherits the app's sans. */
	fontFamily: string | undefined;
	fontSizePx: number;
	lineHeight: number;
	isBold: boolean;
	/** Added spacing in em. */
	letterSpacing: number;
	wordSpacing: number;
	paragraphSpacing: number;
	isJustified: boolean;
	/** The user's switch; never set (null), justified text hyphenates and left text breaks only between words. */
	hyphenation: boolean | null;
	/** Scroll layout's text column, margins included. */
	columnPx: number;
	marginPx: number;
	/** The book's `lang`: it picks the hyphenation dictionary; a span's own `lang` overrides it. */
	lang: string;
	formatting: BookFormatting;
};

/** The reader's text settings as the CSS variables reader.css reads; every change is a relayout. */
export function applyTypography(host: HTMLElement, t: Typography): void {
	const style = host.style;
	style.fontFamily = t.fontFamily ?? "";
	style.fontSize = `${t.fontSizePx}px`;
	const vars: Record<string, string | null> = {
		"--reader-line-height": String(t.lineHeight),
		"--reader-font-weight": t.isBold ? "700" : null,
		"--reader-letter-spacing": t.letterSpacing ? `${t.letterSpacing}em` : null,
		"--reader-word-spacing": t.wordSpacing ? `${t.wordSpacing}em` : null,
		"--reader-paragraph-spacing": `${t.paragraphSpacing}em`,
		"--reader-text-align": t.isJustified ? "justify" : null,
		"--reader-hyphens": (t.hyphenation ?? t.isJustified) ? "auto" : null,
		"--lf-column": `${t.columnPx}px`,
		"--lf-margin": `${t.marginPx}px`,
	};
	for (const [name, value] of Object.entries(vars)) {
		if (value === null) style.removeProperty(name);
		else style.setProperty(name, value);
	}
	host.lang = t.lang;
	host.dataset.formatting = t.formatting;
}
