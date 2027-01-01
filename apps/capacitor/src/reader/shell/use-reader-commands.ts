import { SETTING_CONSTRAINTS } from "@lesefluss/core";
import { useRouter } from "@tanstack/react-router";
import { useRegisterCommands } from "@/commands/registry";
import type { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import type { AnnotationTab } from "@/pages/reader/annotations-panel";
import type { BookmarkRow } from "@/pages/reader/bookmark-list";
import { bookDetailsHref, bookmarkTargets, readerActionCommands } from "@/pages/reader/commands";
import type { Book, Chapter } from "@/services/db/schema";
import { readerKeyCommandsFor } from "./key-commands";
import { readAloudCommand } from "./read-aloud-command";
import { type SessionPause, sessionPauseCommand } from "./session-pause-command";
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
	open: (sheet: "search" | "appearance" | "annotations", tab?: AnnotationTab) => void;
	pane: { canDock: boolean; isDocked: boolean; togglePin: () => void };
	fullscreen: { isOn: boolean; toggle: () => void; exit: () => void } | null;
	isSelecting: boolean;
	clearSelection: () => void;
	/** A sheet, the appearance popover or a selection takes the keys. */
	isBlocked: boolean;
	view: LayoutView | null;
	/** Set while the search hit bar shows. */
	closeSearch: (() => void) | null;
	pause: SessionPause;
};

/** The reader's palette actions. */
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
			id: "reader.scene",
			title: "Who is in this scene",
			keywords: ["glossary", "characters", "names", "people"],
			scope: "reader",
			when: () => input.isReady && !input.isBlocked,
			run: () => input.open("annotations", "glossary"),
		},
		{
			id: "reader.pane-pin",
			title: input.pane.isDocked
				? "Open contents as a drawer"
				: "Keep contents open beside the text",
			keywords: ["pane", "panel", "sidebar", "split", "dock", "pin", "glossary"],
			scope: "reader",
			when: () => input.isReady && !input.isBlocked && input.pane.canDock,
			run: input.pane.togglePin,
		},
		sessionPauseCommand(input.pause, () => input.isReady && !input.isBlocked),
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
				list: bookmarkTargets(input.bookmarkRows),
			},
			openBookDetails: () => void router.navigate({ href: bookDetailsHref(book) }),
			fullscreen: input.fullscreen,
			openMini: null,
		}),
	]);
}
