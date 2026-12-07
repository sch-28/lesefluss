import { type BookPayload, IMPORTER_VERSION } from "@lesefluss/book-import";
import { tokenizerVersionOf } from "@lesefluss/core";
import { log } from "../../utils/log";
import { recordOriginal, saveOriginalFile } from "../book-import/commit";
import type { StoredOriginal } from "../book-import/types";
import { queries } from "../db/queries";
import { canKeepOriginals } from "../originals";
import { reportEvent } from "../telemetry";
import { imagesStep } from "./images";
import { type MatchPath, matchOriginal, type OriginalMatch } from "./match";
import type { StoredBookContent, UpgradeStep, UpgradeTrigger } from "./steps";
import { stylingStep } from "./styling";

// Styling first: a book that gains markup carries its images in it, so the image step no longer wants it.
export const UPGRADE_STEPS: readonly UpgradeStep[] = [stylingStep, imagesStep];

export type UpgradeInput = {
	/** The parsed original; `payload.original` holds its bytes. */
	payload: BookPayload;
	trigger: UpgradeTrigger;
	/** The importer version that produced `payload`. */
	importerVersion: number;
	/** Keep `payload.original` when the book has none yet: a re-import or a download, not the open trigger. */
	keepOriginal: boolean;
	/** A page file already in the originals store, recorded instead of `payload.original`. */
	stored?: StoredOriginal;
	/** A match the caller already made against this book's stored text. */
	match?: OriginalMatch;
	/** Aborted before anything is written: nothing is, and the next trigger tries again. */
	signal?: AbortSignal;
	awaitBackgroundWork?: boolean;
};

export type UpgradeResult =
	| {
			outcome: "upgraded";
			path: MatchPath;
			anchors: number;
			images: number;
			fileCopyFailed: boolean;
	  }
	| { outcome: "refused"; reason: string }
	| { outcome: "skipped"; why: "gone" | "aborted" };

/** Counts and the path only: no text or title leaves the device. */
export function reportUpgrade(
	trigger: UpgradeTrigger,
	outcome: "upgraded" | "refused",
	match: Pick<OriginalMatch, "path" | "sharedFraction"> | null,
	reason?: string,
): void {
	reportEvent("book_upgrade", {
		extra: {
			trigger,
			outcome,
			path: match?.path ?? null,
			shared: match ? Math.round(match.sharedFraction * 100) / 100 : null,
			reason: reason ?? null,
		},
	});
}

const running = new Map<string, Promise<UpgradeResult>>();

/**
 * The one entry point that upgrades a book from an original: match the
 * original's text to the stored text, run the automatic steps, keep the
 * file. Runs for one book at a time. The text, its word numbering and
 * everything anchored to words (position, highlights, bookmarks, sessions)
 * stay as they are; a match below the aligner's thresholds changes nothing.
 */
export function runUpgradePipeline(bookId: string, input: UpgradeInput): Promise<UpgradeResult> {
	const previous = running.get(bookId);
	const run = (previous ?? Promise.resolve())
		.catch(() => {})
		.then(() => upgradeBook(bookId, input));
	running.set(bookId, run);
	const clear = () => {
		if (running.get(bookId) === run) running.delete(bookId);
	};
	run.then(clear, clear);
	return run;
}

async function upgradeBook(bookId: string, input: UpgradeInput): Promise<UpgradeResult> {
	const { payload, trigger } = input;
	const book = await queries.getBook(bookId);
	if (!book || book.deleted) return { outcome: "skipped", why: "gone" };
	const original = payload.original;

	const stored = await queries.getBookContent(bookId);
	const wordIndex = await queries.loadBookWordIndex(bookId);
	if (!stored || !wordIndex) throw new Error(`runUpgradePipeline: ${bookId} has no word index`);
	let content: StoredBookContent = {
		content: stored.content,
		markup: stored.markup,
		imageAnchors: stored.imageAnchors,
		tokenizerVersion: tokenizerVersionOf(book.tokenizerVersion),
		wordIndex,
	};
	const match = input.match ?? (await matchOriginal(content, payload.content));
	if (input.signal?.aborted) return { outcome: "skipped", why: "aborted" };
	if (!match.ok) {
		log.warn("book-upgrade", `${trigger} upgrade refused for ${bookId}: ${match.message}`);
		reportUpgrade(trigger, "refused", match, match.reason);
		// The kept original will not match any better on the next open.
		if (trigger === "open") await markUpgraded(bookId, input.importerVersion);
		return { outcome: "refused", reason: match.reason };
	}

	let anchors = 0;
	let images = 0;
	let incomplete = false;
	const background: Promise<unknown>[] = [];
	for (const step of UPGRADE_STEPS) {
		if (!step.wanted(content, trigger)) continue;
		const result = await step.run({ bookId, trigger, content, payload, match });
		anchors += result.anchors;
		images += result.images;
		incomplete ||= !!result.incomplete;
		if (result.markup) content = { ...content, markup: result.markup };
		if (result.background) background.push(result.background);
	}

	// After the anchors: an open reader must not see an original without them.
	let fileCopyFailed = false;
	if (input.keepOriginal && input.stored && !book.filePath) {
		await recordOriginal(bookId, input.stored, payload.fileFormat);
	} else if (input.keepOriginal && original && !book.filePath && canKeepOriginals()) {
		fileCopyFailed = (await saveOriginalFile(bookId, original, payload.fileFormat)) === null;
		if (fileCopyFailed) reportEvent("book_original_attach_error");
	}
	await markUpgraded(bookId, incomplete ? IMPORTER_VERSION : input.importerVersion);
	if (input.awaitBackgroundWork) await Promise.all(background);

	log(
		"book-upgrade",
		`${trigger} upgrade of ${bookId} by ${match.path}: ${anchors} anchors, ${images} images${
			fileCopyFailed ? ", file copy failed" : ""
		}`,
	);
	reportUpgrade(trigger, "upgraded", match);
	return { outcome: "upgraded", path: match.path, anchors, images, fileCopyFailed };
}

export function markUpgraded(bookId: string, importerVersion: number): Promise<void> {
	return queries.updateBook(bookId, { upgradeImporterVersion: importerVersion }, Date.now(), {
		isDeviceLocal: true,
	});
}
