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
};

/**
 * One automatic step of the pipeline. A step may write only what the book
 * shows beside its text (images, markup): never the text, its word numbering
 * or anything anchored to words. Styling (LESE-109.3) is added here as an
 * identity revision; the full re-import (LESE-109.4) is a tap, not a step.
 */
export type UpgradeStep = {
	name: string;
	/** Whether the book lacks this step's output; the open trigger parses nothing when no step does. */
	wanted: (content: Pick<StoredBookContent, "markup" | "imageAnchors">) => boolean;
	run: (context: UpgradeContext) => Promise<StepResult>;
};
