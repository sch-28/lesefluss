import { z } from "zod";
import { POSITIONS_PER_PAGE } from "./books";

const MB = 1024 * 1024;

/**
 * The largest file of each page format the app imports and shows, measured in
 * spike LESE-262.22. Every cap stays below 2 GiB: the Android local server
 * reads ranges with int offsets.
 */
export const PAGE_FILE_CAPS = Object.freeze({
	pdf: 500 * MB,
	/** Extrapolated from a 500 MB stored and a 200 MB Zip64 archive until a phone opens a larger one. */
	cbz: 1536 * MB,
});

export type PageFileFormat = keyof typeof PAGE_FILE_CAPS;

/** Text formats are read whole into memory, so they keep the older, smaller limit. */
export const TEXT_IMPORT_MAX_BYTES = 100 * MB;

export const PAGE_DIRECTIONS = ["ltr", "rtl"] as const;
export type PageDirection = (typeof PAGE_DIRECTIONS)[number];

/** Page colours other than the original: a display filter, never a change to the file. */
export const PAGE_COLOURS = ["dark", "sepia"] as const;
export type PageColours = (typeof PAGE_COLOURS)[number];

/** Contrast and brightness of shown pages in percent; 100 is the page as drawn. */
export const PAGE_ADJUSTMENTS = Object.freeze({
	contrast: { min: 50, max: 200, step: 5 },
	brightness: { min: 50, max: 150, step: 5 },
});

/** Quarter turns clockwise a book's pages are shown at; no rotation is left out. */
export const PAGE_ROTATIONS = [90, 180, 270] as const;
export type PageRotation = 0 | (typeof PAGE_ROTATIONS)[number];

const percentOf = ({ min, max }: { min: number; max: number }) =>
	z.number().int().min(min).max(max).optional();

/**
 * The page options that belong to the book and sync with it. Fit and layout
 * depend on the screen and stay on each device. Closed: an unknown key is refused.
 * `offset` shifts double-page pairing by one page. Every key after `coverAlone`
 * is optional so options written before it still parse, and left out at its
 * default so a server that pre-dates it keeps taking the push.
 */
export const PageOptionsSchema = z
	.object({
		direction: z.enum(PAGE_DIRECTIONS),
		coverAlone: z.boolean(),
		offset: z.boolean().optional(),
		colours: z.enum(PAGE_COLOURS).optional(),
		contrast: percentOf(PAGE_ADJUSTMENTS.contrast),
		brightness: percentOf(PAGE_ADJUSTMENTS.brightness),
		rotation: z.union([z.literal(0), ...PAGE_ROTATIONS.map((turn) => z.literal(turn))]).optional(),
	})
	.strict();

export type PageOptions = z.infer<typeof PageOptionsSchema>;

/** What a book without options of its own shows. */
export const DEFAULT_PAGE_OPTIONS: PageOptions = Object.freeze({
	direction: "ltr",
	coverAlone: true,
});

/** Options as stored and synced: each optional key only away from its default, so they read the same everywhere. */
export function storedPageOptions({
	offset,
	colours,
	contrast,
	brightness,
	rotation,
	...rest
}: PageOptions): PageOptions {
	return {
		...rest,
		...(offset && { offset }),
		...(colours && { colours }),
		...(contrast !== undefined && contrast !== 100 && { contrast }),
		...(brightness !== undefined && brightness !== 100 && { brightness }),
		...(rotation && { rotation }),
	};
}

/** The stored JSON of a book's page options, or null when there is none or it is malformed. */
export function parsePageOptions(json: string | null | undefined): PageOptions | null {
	if (!json) return null;
	try {
		const parsed = PageOptionsSchema.safeParse(JSON.parse(json));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

/** File extensions a kept original may have, as `originalFormat` syncs them. */
export const SYNCED_ORIGINAL_FORMATS = [
	"txt",
	"md",
	"epub",
	"html",
	"htm",
	"pdf",
	"cbz",
	"cbr",
] as const;

export type SyncedOriginalFormat = (typeof SYNCED_ORIGINAL_FORMATS)[number];

export function isSyncedOriginalFormat(value: unknown): value is SyncedOriginalFormat {
	return (SYNCED_ORIGINAL_FORMATS as readonly unknown[]).includes(value);
}

/**
 * Why a page book's entry may not sync, or null when it may. Its count must be
 * whole pages and it carries no text: words in it would be read as pages.
 */
export function pageBookEntryIssue(book: {
	positionUnit?: string | null;
	wordCount: number | null;
	wordPosition: number;
	content?: string | null;
	markup?: string | null;
	seriesId?: string | null;
}): string | null {
	if (book.positionUnit !== "page") return null;
	const count = book.wordCount ?? 0;
	if (count < POSITIONS_PER_PAGE || count % POSITIONS_PER_PAGE !== 0) {
		return "a page book counts whole pages";
	}
	if (book.wordPosition > count) return "a page book's position is past its last page";
	if (book.content || book.markup) return "a page book carries no text";
	if (book.seriesId) return "a page book is no serial chapter";
	return null;
}
