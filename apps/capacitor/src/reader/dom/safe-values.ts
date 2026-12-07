export function isOwnImageUrl(url: string): boolean {
	return /^data:image\//i.test(url) || url.startsWith("blob:");
}

export function safeHref(href: unknown): string | null {
	if (typeof href !== "string") return null;
	try {
		const url = new URL(href);
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
	} catch {
		return null;
	}
}

export function spanCount(value: unknown): number | undefined {
	return Number.isInteger(value) && (value as number) > 1
		? Math.min(value as number, 1000)
		: undefined;
}

export function pixelSize(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0
		? Math.round(Math.min(value, 10_000))
		: undefined;
}

/** A CSS string literal; escapes stop the marker from ending the string early. */
export function cssString(value: string): string {
	return `"${value.replace(/["\\\n\r\f]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;
}
