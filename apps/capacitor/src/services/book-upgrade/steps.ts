import type { BookPayload } from "@lesefluss/book-import";
import type { TokenizerVersion, WordIndex } from "@lesefluss/core";
import type { OriginalMatch } from "./match";

export type UpgradeTrigger = "reimport" | "open" | "catalog";

export type StoredBookContent = {
	content: string;
	markup: string | null;
	imageAnchors: string | null;
	tokenizerVersion: TokenizerVersion;
	wordIndex: WordIndex;
};

export type UpgradeContext = {
	bookId: string;
	trigger: UpgradeTrigger;
	content: StoredBookContent;
	payload: BookPayload;
	match: Extract<OriginalMatch, { ok: true }>;
};

export type StepResult = {
	anchors: number;
	images: number;
	/** Writes that may finish after the pipeline returned (image rows). */
	background?: Promise<unknown>;
	/** The markup the book now has, which later steps see. */
	markup?: string;
	/** The step may succeed on a later run, so the book is not marked as upgraded by it. */
	incomplete?: boolean;
};

/**
 * One automatic step of the pipeline. A step may write only what the book
 * shows beside its text (images, markup): never the text, its word numbering
 * or anything anchored to words. The full re-import, which changes the text,
 * is the owner's tap (`reimportBook`), not a step.
 */
export type UpgradeStep = {
	name: string;
	/** Whether the book lacks this step's output; the open trigger parses nothing when no step does. */
	wanted: (
		content: Pick<StoredBookContent, "markup" | "imageAnchors">,
		trigger: UpgradeTrigger,
	) => boolean;
	run: (context: UpgradeContext) => Promise<StepResult>;
};
