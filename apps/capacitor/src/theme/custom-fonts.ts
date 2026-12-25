import type { CustomFontFormat } from "../services/db/schema";
import type { FontFamily } from "./reader-fonts";

/** A font of a few hundred kB is typical; past this a file is more likely a CJK set the SQLite bridge chokes on. */
export const CUSTOM_FONT_MAX_BYTES = 5 * 1024 * 1024;

export const CUSTOM_FONT_ACCEPT =
	".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2,font/sfnt,application/x-font-ttf,application/x-font-otf,application/font-sfnt";

export type CustomFont = { id: string; name: string; format: CustomFontFormat };

const ID_PREFIX = "font:";

export const isCustomFontId = (value: string | null | undefined): value is string =>
	!!value?.startsWith(ID_PREFIX);

export const customFontId = (sha256: string) => `${ID_PREFIX}${sha256}`;

/** The CSS family name: unique per file, never a name a book or the system might also use. */
const faceName = (id: string) => `LF Custom ${id.slice(ID_PREFIX.length, ID_PREFIX.length + 12)}`;

export function customFontFamily(font: CustomFont): FontFamily {
	const face = faceName(font.id);
	return {
		value: font.id,
		label: font.name,
		name: font.name,
		stack: `"${face}", sans-serif`,
		face,
	};
}

/** By the first bytes, not the name or MIME type: pickers on Android report fonts as octet-stream. */
export function sniffFontFormat(bytes: ArrayBuffer): CustomFontFormat | null {
	if (bytes.byteLength < 12) return null;
	const head = new Uint8Array(bytes, 0, 4);
	const tag = String.fromCharCode(...head);
	if (tag === "wOF2") return "woff2";
	if (tag === "OTTO") return "otf";
	if (tag === "true" || (head[0] === 0 && head[1] === 1 && head[2] === 0 && head[3] === 0))
		return "ttf";
	return null;
}

/** The file name without its extension, as the picker shows it. */
export function fontNameFromFile(fileName: string): string {
	const base = fileName
		.replace(/\.[^.]+$/, "")
		.replace(/[_]+/g, " ")
		.trim();
	return (base || "Font").slice(0, 60);
}

export type FontFileCheck =
	| { ok: true; format: CustomFontFormat }
	| { ok: false; reason: "too-large" | "not-a-font" | "damaged" };

export type LoadFace = (family: string, bytes: ArrayBuffer) => Promise<unknown>;

const loadWithFontFace: LoadFace = (family, bytes) => new FontFace(family, bytes).load();

/** Parses the font the way the reader will: a file the browser cannot load is damaged. */
export async function checkFontFile(
	bytes: ArrayBuffer,
	load: LoadFace = loadWithFontFace,
): Promise<FontFileCheck> {
	if (bytes.byteLength > CUSTOM_FONT_MAX_BYTES) return { ok: false, reason: "too-large" };
	const format = sniffFontFormat(bytes);
	if (!format) return { ok: false, reason: "not-a-font" };
	if (typeof FontFace === "undefined" && load === loadWithFontFace) return { ok: true, format };
	try {
		await load("LF Font Check", bytes);
	} catch {
		return { ok: false, reason: "damaged" };
	}
	return { ok: true, format };
}

export const FONT_FILE_MESSAGES: Record<Exclude<FontFileCheck, { ok: true }>["reason"], string> = {
	"too-large": `That font file is larger than ${CUSTOM_FONT_MAX_BYTES / 1024 / 1024} MB.`,
	"not-a-font": "That file is not a TTF, OTF or WOFF2 font.",
	damaged: "That font file is damaged and could not be read.",
};

const registered = new Map<string, FontFamily>();

/** Adds the font to `document.fonts` once; returns its family for the reader. */
export function registerCustomFont(font: CustomFont, bytes: ArrayBuffer): FontFamily {
	const known = registered.get(font.id);
	if (known) return known;
	const family = customFontFamily(font);
	if (typeof FontFace !== "undefined" && document.fonts && family.face) {
		const face = new FontFace(family.face, bytes, { display: "block" });
		document.fonts.add(face);
		void face.load().catch(() => {});
	}
	registered.set(font.id, family);
	return family;
}

export function unregisterCustomFont(id: string): void {
	const family = registered.get(id);
	registered.delete(id);
	if (!family?.face || !document.fonts) return;
	for (const face of document.fonts)
		if (face.family.replace(/"/g, "") === family.face) document.fonts.delete(face);
}

/** A registered added font by id; undefined for a font this device does not have. */
export const registeredCustomFont = (id: string): FontFamily | undefined => registered.get(id);
