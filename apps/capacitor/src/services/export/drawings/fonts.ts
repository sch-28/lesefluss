import { EXPORT_FONT_SOURCE } from "@lesefluss/core";
import fontkit, { type Font } from "@pdf-lib/fontkit";
import { version as pdfjsVersion } from "pdfjs-dist/package.json";
import { sha256OfBytes } from "@/services/originals/paths";

/** A font a note may be written in: its bytes to embed and its face to measure and find glyphs with. */
export type NoteFont = { name: string; bytes: Uint8Array; face: Font };

/** A Noto face fetched on the first export that needs it: pinned by version and checked by hash. */
export type DownloadableFont = {
	id: string;
	subset: string;
	version: string;
	sha256: string;
	/** The characters it is fetched for. */
	covers: RegExp;
};

const CJK = /[\p{Script=Han}\p{Script=Bopomofo}　-〿＀-￯]/u;

export const DOWNLOADABLE_FONTS: readonly DownloadableFont[] = [
	noto(
		"noto-sans-arabic",
		"arabic",
		"5.3.1",
		"40b54820d53b3c2e40e437cc47afe084a8a8997a90656a593f16982a030dace2",
		/\p{Script=Arabic}/u,
	),
	noto(
		"noto-sans-hebrew",
		"hebrew",
		"5.3.1",
		"47202b2373dbd7f2aa17958ff4585ade5020eda652016fcb9425356534894e10",
		/\p{Script=Hebrew}/u,
	),
	noto(
		"noto-sans-devanagari",
		"devanagari",
		"5.3.2",
		"609d7fe0b6b02e5fb4e3961142bb75b6069f60ec19894960c6a159bbedf68636",
		/\p{Script=Devanagari}/u,
	),
	noto(
		"noto-sans-bengali",
		"bengali",
		"5.3.1",
		"a60b5fe75bef803141443cf285fee4386416f178b187c75cf92d7e9c72c923f0",
		/\p{Script=Bengali}/u,
	),
	noto(
		"noto-sans-gurmukhi",
		"gurmukhi",
		"5.3.1",
		"638a378c25f01946f6d54fd23008f4c2547d9590d816521a4fdff91f856cbc9b",
		/\p{Script=Gurmukhi}/u,
	),
	noto(
		"noto-sans-gujarati",
		"gujarati",
		"5.3.1",
		"b91978d9f23e2d90e8b526157f3c2138e57a35e3af5951331accf9f71bee66ef",
		/\p{Script=Gujarati}/u,
	),
	noto(
		"noto-sans-oriya",
		"oriya",
		"5.3.1",
		"93aa9e56412b46e81bcc194a7a54557d0d97491873706dac0f7f7f8a2f9d0130",
		/\p{Script=Oriya}/u,
	),
	noto(
		"noto-sans-tamil",
		"tamil",
		"5.3.1",
		"f04382eb089ef45f5e0132694b5922031757d78d1b5b32d3ae42975f850c5465",
		/\p{Script=Tamil}/u,
	),
	noto(
		"noto-sans-telugu",
		"telugu",
		"5.3.1",
		"cf38f644cf4f6526ddd9561d30a75806627c996d687940bf519b7c4f3973efe2",
		/\p{Script=Telugu}/u,
	),
	noto(
		"noto-sans-kannada",
		"kannada",
		"5.3.1",
		"b47a84d0bcb23994b56ecba18ae8a3ef40856a313dc417e7d3f78f5c6500f9c9",
		/\p{Script=Kannada}/u,
	),
	noto(
		"noto-sans-malayalam",
		"malayalam",
		"5.3.1",
		"d6034e1aa34874251acbb99ffc7180683c92250b72001993fe53765c13bc2a02",
		/\p{Script=Malayalam}/u,
	),
	noto(
		"noto-sans-sinhala",
		"sinhala",
		"5.3.1",
		"f8717f5f5916f8f7e4640ee3b6777e915780e0880792ccb7759c4592443aa0ea",
		/\p{Script=Sinhala}/u,
	),
	noto(
		"noto-sans-thai",
		"thai",
		"5.3.1",
		"701ae675851cf42d80a822a583b99811be33987cde095a3d9dc10f72fc9d535a",
		/\p{Script=Thai}/u,
	),
	noto(
		"noto-sans-lao",
		"lao",
		"5.3.1",
		"fc9967f5c081f7f56208e2de63b9999f020358f0af4c0daa80991346324ef3f0",
		/\p{Script=Lao}/u,
	),
	noto(
		"noto-sans-myanmar",
		"myanmar",
		"5.3.1",
		"dc37b2f77eef4efe0720620dc12549b9c01d1534af489735032cd9e2292df1d8",
		/\p{Script=Myanmar}/u,
	),
	noto(
		"noto-sans-khmer",
		"khmer",
		"5.3.1",
		"0904dd1e7f019a1876edd436df455497e3fd7fce363693980616fbfd5617e454",
		/\p{Script=Khmer}/u,
	),
	noto(
		"noto-sans-georgian",
		"georgian",
		"5.3.2",
		"d235cb3b62d3c4b77b0381e6f3fd20c41aa7de5a71822b875e78d2fd303ecd16",
		/\p{Script=Georgian}/u,
	),
	noto(
		"noto-sans-armenian",
		"armenian",
		"5.3.1",
		"ccef71e1388dc0a2dfdf4585501167095256b7bb44a6ef7ff5b98599cdccc3c6",
		/\p{Script=Armenian}/u,
	),
	noto(
		"noto-sans-ethiopic",
		"ethiopic",
		"5.3.1",
		"794dc01c45bb30203ad3a00ee4d7bf3a7518ed342f6447d757c4e5847cb2ec6c",
		/\p{Script=Ethiopic}/u,
	),
	noto(
		"noto-sans-kr",
		"korean",
		"5.3.2",
		"3ff71be5e803ccf84b3717ef4efc88cee21e94a8eceb1e66c51e46a58a2f0495",
		/\p{Script=Hangul}/u,
	),
	noto(
		"noto-sans-jp",
		"japanese",
		"5.3.2",
		"99923c82c0e98b48d8279580b2652465db532f3879e5bda0c2c2bb5944fc0ef4",
		/[\p{Script=Hiragana}\p{Script=Katakana}]/u,
	),
	noto(
		"noto-sans-sc",
		"chinese-simplified",
		"5.3.2",
		"f1caaade72a6d83bf7f38ece3e837d106e333a5915d8460f4ba3d26a8573f2f1",
		CJK,
	),
	noto(
		"noto-sans-tc",
		"chinese-traditional",
		"5.3.2",
		"ac2b50fc8aef3350e611b7dd32515a7f2250bffadc32c4a1f245881babccd4b5",
		CJK,
	),
];

function noto(id: string, subset: string, version: string, sha256: string, covers: RegExp) {
	return { id, subset, version, sha256, covers };
}

export const fontUrl = ({ id, subset, version }: DownloadableFont) =>
	`${EXPORT_FONT_SOURCE}${id}@${version}/${subset}-400-normal.ttf`;

/** pdf.js's Liberation Sans, which the app ships already: Latin, Greek and Cyrillic. */
export function bundledFontUrl(base = import.meta.env.BASE_URL): string {
	const page = globalThis.location?.href ?? "http://localhost/";
	return new URL(`${base}pdfjs/${pdfjsVersion}/standard_fonts/LiberationSans-Regular.ttf`, page)
		.href;
}

export type FontCache = {
	get(url: string): Promise<Uint8Array | null>;
	put(url: string, bytes: Uint8Array): Promise<void>;
};

const CACHE_NAME = "lesefluss-export-fonts-v1";
const kept = new Map<string, Uint8Array>();

/** Cache Storage where the platform has it, else this session's memory. */
export const browserFontCache: FontCache = {
	async get(url) {
		const memory = kept.get(url);
		if (memory) return memory;
		const cache = await openCache();
		const hit = await cache?.match(url).catch(() => undefined);
		return hit ? new Uint8Array(await hit.arrayBuffer()) : null;
	},
	async put(url, bytes) {
		kept.set(url, bytes);
		const cache = await openCache();
		await cache
			?.put(
				url,
				new Response(bytes as Uint8Array<ArrayBuffer>, { headers: { "Content-Type": "font/ttf" } }),
			)
			.catch(() => undefined);
	},
};

const openCache = () =>
	globalThis.caches ? globalThis.caches.open(CACHE_NAME).catch(() => null) : Promise.resolve(null);

export class FontUnavailableError extends Error {
	constructor(readonly font: string) {
		super("EXPORT_FONT_UNAVAILABLE");
	}
}

export type FontIO = {
	fetch: (url: string) => Promise<Response>;
	cache: FontCache;
	bundledUrl: string;
	fonts?: readonly DownloadableFont[];
};

const defaultIO = (): FontIO => ({
	fetch: (url) => fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" }),
	cache: browserFontCache,
	bundledUrl: bundledFontUrl(),
});

/**
 * The fonts that write `texts`: the bundled one first, then each downloadable face
 * a character no earlier font has asks for. Throws `FontUnavailableError` when one
 * cannot be fetched or does not match its hash.
 */
export async function fontsFor(
	texts: readonly string[],
	io: FontIO = defaultIO(),
): Promise<NoteFont[]> {
	const bundled = await fetchBytes(io, io.bundledUrl);
	if (!bundled) throw new FontUnavailableError("bundled");
	const fonts = [noteFont("bundled", bundled)];
	const wanted = new Set<number>();
	for (const text of texts) {
		for (const char of text) {
			const code = char.codePointAt(0) ?? 0;
			if (!isSpaceOrControl(char)) wanted.add(code);
		}
	}
	const tried = new Set<string>();
	for (;;) {
		const uncovered = [...wanted].filter(
			(code) => !fonts.some(({ face }) => face.hasGlyphForCodePoint(code)),
		);
		const next = (io.fonts ?? DOWNLOADABLE_FONTS).find(
			(candidate) =>
				!tried.has(candidate.id) &&
				uncovered.some((code) => candidate.covers.test(String.fromCodePoint(code))),
		);
		if (!next) return fonts;
		tried.add(next.id);
		fonts.push(noteFont(next.id, await downloaded(io, next)));
	}
}

const isSpaceOrControl = (char: string) => /[\s\p{Cc}\p{Cf}]/u.test(char);

function noteFont(name: string, bytes: Uint8Array): NoteFont {
	return { name, bytes, face: fontkit.create(bytes) };
}

async function downloaded(io: FontIO, font: DownloadableFont): Promise<Uint8Array> {
	const url = fontUrl(font);
	const cached = await io.cache.get(url).catch(() => null);
	if (cached && (await hashOf(cached)) === font.sha256) return cached;
	const bytes = await fetchBytes(io, url);
	if (!bytes || (await hashOf(bytes)) !== font.sha256) throw new FontUnavailableError(font.id);
	await io.cache.put(url, bytes).catch(() => undefined);
	return bytes;
}

const hashOf = (bytes: Uint8Array) =>
	sha256OfBytes(
		bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
	);

async function fetchBytes(io: FontIO, url: string): Promise<Uint8Array | null> {
	try {
		const response = await io.fetch(url);
		return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
	} catch {
		return null;
	}
}
