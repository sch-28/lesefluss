import type { ImportImageAnchor } from "@lesefluss/book-import";
import { type EqualRun, translateWordPosition, type WordIndex } from "@lesefluss/core";
import { patchCachedAnchors, storeBookImages } from "../book-import/store-images";
import { queries } from "../db/queries";
import type { ImageAnchor } from "../db/schema";
import type { UpgradeStep } from "./steps";

/**
 * Image anchors of the original placed on the stored words. An image in text
 * the stored book lacks moves forward to the next word it has; one past the
 * last matched word closes the book.
 */
export function projectImageAnchors(
	anchors: readonly ImportImageAnchor[],
	originalIndex: WordIndex,
	runs: readonly EqualRun[],
	storedWordCount: number,
): ImageAnchor[] {
	const last = runs.at(-1);
	const matchedEnd = last ? last.from + last.length : 0;
	return anchors.map((anchor) => {
		const word = originalIndex.wordAtOrAfter(anchor.startByte);
		const stored =
			word >= matchedEnd ? storedWordCount : translateWordPosition(runs, word, "forward").position;
		return { word: stored, key: anchor.key, alt: anchor.alt };
	});
}

function hasAnchors(imageAnchors: string | null): boolean {
	return queries.parseImageAnchors(imageAnchors).length > 0;
}

/**
 * Only a book without image anchors gains them: anchors a book already
 * has came from its own import and stay. A book-format book carries its
 * images in its markup, which is step 2's. On open, a checked `[]` came from
 * the parser a re-parse would run, so only an unchecked column is re-parsed;
 * a re-import or a download may be another edition, where `[]` still gains them.
 */
export const imagesStep: UpgradeStep = {
	name: "images",
	wanted: (content, trigger) =>
		!content.markup &&
		(trigger === "open" ? content.imageAnchors === null : !hasAnchors(content.imageAnchors)),
	async run({ bookId, trigger, content, payload, match }) {
		const anchors = projectImageAnchors(
			payload.imageAnchors ?? [],
			match.originalIndex,
			match.runs,
			content.wordIndex.wordCount,
		);
		patchCachedAnchors(bookId, await queries.writeImageAnchors(bookId, anchors));
		const images = payload.images ?? [];
		return {
			anchors: anchors.length,
			images: images.length,
			background:
				images.length > 0
					? storeBookImages(
							bookId,
							images,
							trigger === "open" ? "book_images_upgrade_error" : "book_images_attach_error",
						)
					: undefined,
		};
	},
};
