import type { Command } from "@/commands/registry";
import {
	appearanceCommand,
	bookDetailsCommand,
	bookmarkTargets,
	contentsCommand,
	fullscreenCommands,
	goToCommands,
	nextBookmarkCommand,
} from "@/pages/reader/commands";
import { nextBookmarkWord } from "@/pages/reader/use-reader-bookmarks";
import type { Chapter } from "@/services/db/schema";
import type { PageBookmarks } from "./use-page-bookmarks";

export type PageActions = {
	/** The pages are open, with no sheet and no drawing over them. */
	isFree: () => boolean;
	open: (sheet: "appearance" | "annotations") => void;
	hasContents: boolean;
	chapters: readonly Pick<Chapter, "title" | "startWord">[];
	bookmarks: Pick<PageBookmarks, "rows">;
	goToWord: ((word: number) => void) | undefined;
	/** The last position shown, on both pages of a spread. */
	shownEnd: number;
	openBookDetails: () => void;
	fullscreen: { isOn: boolean; toggle: () => void; exit: () => void } | null;
};

/** The text reader's actions that fit a page view, under the same ids and keys. */
export function pageActionCommands(input: PageActions): Command[] {
	const { isFree, bookmarks } = input;
	const goToWord = (word: number) => input.goToWord?.(word);
	const goToNextBookmark = () => {
		const words = bookmarks.rows.map((row) => row.word);
		const word = nextBookmarkWord(words, input.shownEnd);
		if (word !== null) goToWord(word);
	};
	return [
		appearanceCommand(() => input.open("appearance"), isFree),
		contentsCommand(
			() => input.open("annotations"),
			() => isFree() && input.hasContents,
		),
		nextBookmarkCommand(goToNextBookmark, () => isFree() && bookmarks.rows.length > 0),
		bookDetailsCommand(input.openBookDetails, isFree),
		...fullscreenCommands(input.fullscreen, {
			when: isFree,
			// Escape closes a selection on the page first, as on text.
			canEscape: () => isFree() && !document.querySelector("[data-selection-bar]"),
		}),
		...goToCommands(input.chapters, bookmarkTargets(bookmarks.rows), goToWord, isFree),
	];
}
