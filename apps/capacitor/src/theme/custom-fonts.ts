import type { CustomFontFormat } from "../services/db/schema";
import type { FontFamily } from "./reader-fonts";

/** A font of a few hundred kB is typical; past this a file is more likely a CJK set the SQLite bridge chokes on. */
export const CUSTOM_FONT_MAX_BYTES = 5 * 1024 * 1024;

export const CUSTOM_FONT_ACCEPT =
	".ttf,.otf,.woff2,font/ttf,font/otf,font/woff2,font/sfnt,application/x-font-ttf,application/x-font-otf,application/font-sfnt";

export const FONT_NAME_MAX = 60;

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

/** Style words a file name carries after the family: "Inter-Regular", "Roboto-VariableFont_wght". */
const STYLE_SUFFIX = /[-_ ]+(regular|book|roman|normal|text|variable(font)?(_[a-z,]+)?|vf)$/i;

/** The file name without its extension and style suffix, for a font whose own name can't be read. */
export function fontNameFromFile(fileName: string): string {
	const base = fileName
		.replace(/\.[^.]+$/, "")
		.replace(/\[[^\]]*\]$/, "")
		.replace(STYLE_SUFFIX, "")
		.replace(/[_]+/g, " ")
		.trim();
	return (base || "Font").slice(0, FONT_NAME_MAX);
}

const NAME_BYTES_MAX = 256;

/**
 * The family name a TTF or OTF file gives itself in its `name` table: the
 * typographic family (ID 16), else the family (ID 1). WOFF2 is compressed, so
 * it has none to read here; a damaged table gives null too.
 */
export function fontNameFromBytes(bytes: ArrayBuffer): string | null {
	try {
		const view = new DataView(bytes);
		if (view.getUint32(0) === 0x774f4632) return null;
		const tableCount = view.getUint16(4);
		let nameTable = -1;
		for (let i = 0; i < tableCount; i++) {
			const record = 12 + i * 16;
			if (view.getUint32(record) === 0x6e616d65) nameTable = view.getUint32(record + 8);
		}
		if (nameTable < 0) return null;
		const count = view.getUint16(nameTable + 2);
		const strings = nameTable + view.getUint16(nameTable + 4);
		const found = new Map<number, string>();
		for (let i = 0; i < count; i++) {
			const record = nameTable + 6 + i * 12;
			const platform = view.getUint16(record);
			const language = view.getUint16(record + 4);
			const nameId = view.getUint16(record + 6);
			if (nameId !== 1 && nameId !== 16) continue;
			const isWindowsEnglish = platform === 3 && language === 0x409;
			if (found.has(nameId) && !isWindowsEnglish) continue;
			// A crafted table could repeat one long string 65535 times; the name is cut short anyway.
			const length = Math.min(view.getUint16(record + 8), NAME_BYTES_MAX);
			const at = strings + view.getUint16(record + 10);
			const text =
				platform === 1
					? String.fromCharCode(...new Uint8Array(bytes, at, length))
					: utf16be(view, at, length);
			if (text.trim()) found.set(nameId, text.trim());
			if (nameId === 16 && isWindowsEnglish && found.has(16)) break;
		}
		const name = found.get(16) ?? found.get(1);
		return name ? name.slice(0, FONT_NAME_MAX) : null;
	} catch {
		return null;
	}
}

function utf16be(view: DataView, at: number, length: number): string {
	const units: number[] = [];
	for (let i = 0; i + 1 < length; i += 2) units.push(view.getUint16(at + i));
	return String.fromCharCode(...units);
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

/** Keeps the registered family's name in step with a renamed row; the face stays. */
export function renameRegisteredFont(id: string, name: string): void {
	const family = registered.get(id);
	if (family) registered.set(id, { ...family, label: name, name });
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
