import { IMPORTER_VERSION, utf8ByteLength } from "@lesefluss/book-import";
import {
	identityMap,
	parseBookMarkup,
	projectBookMarkup,
	revisionContentHash,
	serializeBookMarkup,
} from "@lesefluss/core";
import { storeBookBlobs } from "../blobs";
import { toBlobImages } from "../book-import/commit";
import { storeBookImages } from "../book-import/store-images";
import { queries } from "../db/queries";
import { reportEvent } from "../telemetry";
import { withLegacyHeadings } from "./legacy-headings";
import { type ReviseResult, reviseBook } from "./revise";
import type { StepResult, UpgradeContext, UpgradeStep } from "./steps";

const NOTHING: StepResult = { anchors: 0, images: 0 };

/** Refusals the next open may not meet again. */
const RETRYABLE_REFUSALS: ReadonlySet<Exclude<ReviseResult, { ok: true }>["reason"]> = new Set([
	"offline",
	"quota",
	"unknown",
	"check-later",
]);

function report(context: UpgradeContext, outcome: string): void {
	reportEvent("book_upgrade_styling", {
		extra: { trigger: context.trigger, path: context.match.path, outcome },
	});
}

function hasImages(markup: string): boolean {
	return (parseBookMarkup(markup)?.imageAnchors.length ?? 0) > 0;
}

/**
 * The original's markup placed on the stored text, as a revision
 * that keeps the text: same words, same numbering, so nothing anchored to a
 * word moves and no device is sent the text again. Markup the projection
 * cannot place is not stored, and the book stays plain.
 *
 * A book that has markup but no images (a synced copy, imported without
 * them) takes the markup of a file attached to it when that one brings
 * images. On open the original is the file the markup came from, so it never does.
 */
export const stylingStep: UpgradeStep = {
	name: "styling",
	wanted: (content, trigger) =>
		!content.markup || (trigger !== "open" && !hasImages(content.markup)),
	async run(context) {
		const { bookId, content, payload, match } = context;
		if (!payload.markup) return NOTHING;
		if (content.markup && payload.markup.imageAnchors.length === 0) return NOTHING;
		const book = await queries.getBook(bookId);
		const stored = await queries.getBookContent(bookId);
		if (!book || !stored) return NOTHING;

		const projected = projectBookMarkup(
			payload.markup,
			{ text: payload.content, index: match.originalIndex },
			{ text: content.content, index: content.wordIndex },
			match.runs,
		);
		if (!projected) {
			report(context, "unprojectable");
			return NOTHING;
		}
		// Only the legacy importer wrote `#` heading lines; in book-format text a `#` paragraph is real text.
		const styled = content.markup ? projected : withLegacyHeadings(projected, content.content);
		const blobImages = await toBlobImages({ ...payload, markup: styled });
		const markup = blobImages?.payload.markup ?? styled;
		const serialized = serializeBookMarkup(markup);

		const result = await reviseBook({
			bookId,
			fromRev: book.contentRev,
			content: content.content,
			markup: serialized,
			chapters: stored.chapters,
			linkRanges: stored.linkRanges,
			tokenizerVersion: content.tokenizerVersion,
			wordCount: content.wordIndex.wordCount,
			size: book.size || utf8ByteLength(content.content),
			contentHash:
				book.contentHash ?? revisionContentHash(content.content, content.tokenizerVersion),
			runs: identityMap(content.wordIndex.wordCount),
			keepsText: true,
			// The text is the old importer's still, which Upgrade book is offered by.
			importerVersion: book.importerVersion ?? IMPORTER_VERSION,
		});
		report(context, result.ok ? "styled" : result.reason);
		if (!result.ok) return { ...NOTHING, incomplete: RETRYABLE_REFUSALS.has(result.reason) };

		const images = payload.images ?? [];
		return {
			anchors: markup.imageAnchors.length,
			images: images.length,
			markup: serialized,
			background: blobImages
				? storeBookBlobs(bookId, blobImages.blobs, blobImages.store)
				: images.length > 0
					? storeBookImages(bookId, images, "book_images_upgrade_error")
					: undefined,
		};
	},
};
