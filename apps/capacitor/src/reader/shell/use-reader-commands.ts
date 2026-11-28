import { SETTING_CONSTRAINTS } from "@lesefluss/core";
import { useRouter } from "@tanstack/react-router";
import { useRegisterCommands } from "@/commands/registry";
import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { readerActionCommands } from "@/pages/reader/commands";
import type { Book, Chapter } from "@/services/db/schema";
import { setReaderChoice } from "@/services/reader-flags";
import { readerKeyCommandsFor } from "./key-commands";
import { readAloudCommand } from "./read-aloud-command";
import type { LayoutView } from "./use-layout-view";
import type { Playback } from "./use-playback";

export type ReaderCommandsInput = {
	book: Book;
	isReady: boolean;
	appearance: Pick<
		ReturnType<typeof useAppearanceSettings>,
		"paginationStyle" | "isEinkMode" | "setPaginationStyle" | "adjustFontSize"
	>;
	playback: Playback;
	/** Set while read-aloud is on and the view has left the spoken word. */
	backToVoice: (() => void) | null;
	chapters: readonly Chapter[];
	goToWord: (word: number) => void;
	bookmarks: { isOnScreen: boolean; toggle: () => void; goToNext: () => void };
	bookmarkRows: readonly BookmarkRow[];
	open: (sheet: "search" | "appearance" | "annotations") => void;
	fullscreen: { isOn: boolean; toggle: () => void; exit: () => void } | null;
	isSelecting: boolean;
	clearSelection: () => void;
	/** A sheet, the appearance popover or a selection takes the keys, as on the classic reader. */
	isBlocked: boolean;
	view: LayoutView | null;
	/** Set while the search hit bar shows. */
	closeSearch: (() => void) | null;
};

/** The classic reader's palette actions, acting on the new reader. */
export function useReaderCommands(input: ReaderCommandsInput) {
	const router = useRouter();
	const { appearance, playback, book } = input;
	const { updateSetting } = useAutoSaveSettings();
	const step = SETTING_CONSTRAINTS.READER_FONT_SIZE.step;
	useRegisterCommands([
		...readerKeyCommandsFor(input),
		{
			id: "reader.close-search",
			title: "Close search",
			scope: "reader",
			keys: ["Escape"],
			inControls: true,
			when: () => !!input.closeSearch && !input.isBlocked,
			run: () => input.closeSearch?.(),
		},
		{
			id: "reader.rsvp-toggle",
			title: playback.rsvp ? "Switch to standard reader" : "Switch to RSVP reader",
			keywords: ["speed reading", "mode"],
			scope: "reader",
			keys: ["r"],
			when: () => input.isReady && !input.isSelecting,
			run: playback.rsvp ? playback.exitRsvp : playback.enterRsvp,
		},
		{
			id: "reader.classic",
			title: "Read in classic reader",
			keywords: ["legacy", "old reader"],
			scope: "reader",
			run: () => setReaderChoice(book.id, "legacy"),
		},
		...readerActionCommands({
			hasContent: input.isReady,
			readerMode: playback.rsvp ? "rsvp" : "standard",
			paginationStyle: appearance.paginationStyle,
			canChangeLayout: !appearance.isEinkMode,
			setPaginationStyle: appearance.setPaginationStyle,
			openSearch: () => input.open("search"),
			openAppearance: () => input.open("appearance"),
			openAnnotations: () => input.open("annotations"),
			stepFontSize: (direction) => appearance.adjustFontSize(direction * step),
			readAloud: readAloudCommand(playback, input, updateSetting),
			chapters: input.chapters,
			goToWord: input.goToWord,
			bookmarks: {
				...input.bookmarks,
				list: input.bookmarkRows.map((row) => ({
					id: row.id,
					word: row.word,
					name: row.label ?? row.firstLine,
				})),
			},
			openBookDetails: () =>
				router.navigate({
					href:
						book.seriesId != null
							? `/tabs/library/series/${book.seriesId}`
							: `/tabs/library/book/${book.id}`,
				}),
			fullscreen: input.fullscreen,
			openMini: null,
		}),
	]);
}
