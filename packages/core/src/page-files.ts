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

/**
 * The page options that belong to the book and sync with it. Fit and layout
 * depend on the screen and stay on each device. Closed: an unknown key is refused.
 * `offset` shifts double-page pairing by one page; optional so options written
 * before it still parse, and left out while off so a server that pre-dates it
 * keeps taking the push.
 */
export const PageOptionsSchema = z
	.object({
		direction: z.enum(PAGE_DIRECTIONS),
		coverAlone: z.boolean(),
		offset: z.boolean().optional(),
	})
	.strict();

export type PageOptions = z.infer<typeof PageOptionsSchema>;

/** What a book without options of its own shows. */
export const DEFAULT_PAGE_OPTIONS: PageOptions = Object.freeze({
	direction: "ltr",
	coverAlone: true,
});

/** Options as stored and synced: `offset` only while on, so they read the same everywhere. */
export function storedPageOptions({ offset, ...rest }: PageOptions): PageOptions {
	return offset ? { ...rest, offset } : rest;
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
