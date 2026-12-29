import type { FileAway } from "@/pages/reader/pages-unavailable";
import type { PageStream } from "@/services/connectors/storage-source";
import { openOriginal } from "@/services/originals";
import { holdOriginal } from "@/services/originals/locks";
import type { ByteSource } from "@/services/originals/paths";

export type OtherPages = "adopted" | "shown" | "damaged";

/** The file a book's pages are read from: a kept original on this device, or one streamed from the user's storage. */
export type PagesFile = {
	/** Names the file; it changes when the file does. */
	readonly key: string;
	readonly isStreamed?: boolean;
	/** Its format: a kept file's by its name, a streamed file's by its first bytes. */
	format(): Promise<string>;
	open(): Promise<ByteSource>;
	/** Keeps the file in place while its pages are shown; returns the release. */
	hold(): () => void;
	/** The pages opened and their count is the book's: what this file proves may now be kept. */
	matched?(): void;
	/** The pages opened, but the book counts others: whether it may take the file on, or show it as it is. */
	otherPages?(pageCount: number): Promise<OtherPages>;
	/** Set when a failed open may pass on a fresh try. */
	retry?(): void;
	/** A file read page by page (format `pse`): its pages, and the book's page count they are shown as. */
	openPageStream?(): Promise<{ stream: PageStream; pageCount: number }>;
};

/** Where a page book's pages come from: `pages` to draw them, `away` to say why they can't be, neither while that is found out. */
export type BookFile = { pages: PagesFile | null; away: FileAway | null };

export function keptFile(filePath: string): PagesFile {
	return {
		key: filePath,
		format: async () => /\.([a-z0-9]+)$/i.exec(filePath)?.[1]?.toLowerCase() ?? "",
		// Any failure to open a kept file reads as unreadable, whatever its code.
		open: () =>
			openOriginal(filePath).catch(() => Promise.reject(new Error("ORIGINAL_UNREADABLE"))),
		hold: () => holdOriginal(filePath),
	};
}
