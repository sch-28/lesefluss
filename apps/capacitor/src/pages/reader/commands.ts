import type { PaginationStyle } from "@lesefluss/core";
import type React from "react";
import type { Command } from "../../commands/registry";
import type { Book, Chapter } from "../../services/db/schema";
import type { BookmarkRow } from "./bookmark-list";
import type { RsvpViewHandle } from "./rsvp-view";
import { isFullscreenEscape } from "./use-fullscreen";
import type { ReaderViewHandle } from "./view-types";

const SCROLL_FRACTION = 0.25;

export type ReaderKeyInput = {
	readerMode: "standard" | "rsvp";
	paginationStyle: PaginationStyle;
	isBlocked: boolean;
	scrollViewRef: React.RefObject<ReaderViewHandle | null>;
	rsvpViewRef: React.RefObject<RsvpViewHandle | null>;
	handleRsvpToggle: () => void;
	/** Exits at the word RSVP is showing. */
	exitRsvpToStandard: () => void;
	hasSelection: boolean;
	cancelSelection: () => void;
};

/** The reader's keyboard commands. Order matters: the first match per key press runs. */
export function readerKeyCommands(input: ReaderKeyInput): Command[] {
	const { readerMode, paginationStyle, scrollViewRef, rsvpViewRef } = input;
	const isFree = () => !input.isBlocked;
	const inRsvp = () => isFree() && readerMode === "rsvp";
	const inPage = () => isFree() && readerMode !== "rsvp" && paginationStyle === "page";
	const inScroll = () => isFree() && readerMode !== "rsvp" && paginationStyle !== "page";
	const rsvp = () => rsvpViewRef.current;
	const turnTowards = (side: 1 | -1) => {
		const view = scrollViewRef.current;
		if (view?.goTowards) view.goTowards(side);
		else if (side === 1) view?.goNext?.();
		else view?.goPrev?.();
	};
	const scrollBy = (sign: 1 | -1) =>
		scrollViewRef.current?.scrollBy?.(sign * window.innerHeight * SCROLL_FRACTION);

	return [
		{
			// Before anything else Escape could mean (leaving RSVP), and even with a toolbar button focused.
			id: "reader.dismiss-selection",
			title: "Clear selection",
			scope: "reader",
			keys: ["Escape"],
			when: () => input.hasSelection,
			inControls: true,
			isHiddenInPalette: true,
			run: input.cancelSelection,
		},
		{
			id: "reader.rsvp-toggle",
			title: readerMode === "rsvp" ? "Switch to standard reader" : "Switch to RSVP reader",
			keywords: ["speed reading", "mode"],
			scope: "reader",
			keys: ["r"],
			when: isFree,
			run: input.handleRsvpToggle,
		},
		{
			id: "rsvp.play",
			title: "Play or pause RSVP",
			scope: "rsvp",
			keys: ["Space"],
			when: inRsvp,
			run: () => rsvp()?.togglePlayPause(),
		},
		{
			id: "rsvp.next-word",
			title: "Forward one word",
			scope: "rsvp",
			keys: ["ArrowRight"],
			when: inRsvp,
			run: () => rsvp()?.forwardWord(),
		},
		{
			id: "rsvp.prev-word",
			title: "Back one word",
			scope: "rsvp",
			keys: ["ArrowLeft"],
			when: inRsvp,
			run: () => rsvp()?.backWord(),
		},
		{
			id: "rsvp.next-sentence",
			title: "Next sentence",
			scope: "rsvp",
			keys: ["Mod+ArrowRight"],
			when: inRsvp,
			run: () => rsvp()?.forwardSentence(),
		},
		{
			id: "rsvp.prev-sentence",
			title: "Previous sentence",
			scope: "rsvp",
			keys: ["Mod+ArrowLeft"],
			when: inRsvp,
			run: () => rsvp()?.backSentence(),
		},
		{
			id: "rsvp.faster",
			title: "Faster",
			keywords: ["speed", "wpm"],
			scope: "rsvp",
			keys: ["ArrowUp"],
			when: inRsvp,
			run: () => rsvp()?.stepWpm(1),
		},
		{
			id: "rsvp.slower",
			title: "Slower",
			keywords: ["speed", "wpm"],
			scope: "rsvp",
			keys: ["ArrowDown"],
			when: inRsvp,
			run: () => rsvp()?.stepWpm(-1),
		},
		{
			id: "rsvp.exit",
			title: "Leave RSVP here",
			scope: "rsvp",
			keys: ["Escape"],
			// The Esc that leaves fullscreen pauses RSVP but stays in it (LESE-65.4 decision 4b8ee366).
			when: () => inRsvp() && !isFullscreenEscape(),
			isHiddenInPalette: true,
			run: input.exitRsvpToStandard,
		},
		{
			id: "page.next",
			title: "Next page",
			scope: "page",
			keys: ["Space", "PageDown"],
			when: inPage,
			run: () => scrollViewRef.current?.goNext?.(),
		},
		{
			id: "page.right",
			title: "Page to the right",
			scope: "page",
			keys: ["ArrowRight"],
			when: inPage,
			isHiddenInPalette: true,
			run: () => turnTowards(1),
		},
		{
			id: "page.left",
			title: "Page to the left",
			scope: "page",
			keys: ["ArrowLeft"],
			when: inPage,
			isHiddenInPalette: true,
			run: () => turnTowards(-1),
		},
		{
			id: "page.prev",
			title: "Previous page",
			scope: "page",
			keys: ["PageUp"],
			when: inPage,
			run: () => scrollViewRef.current?.goPrev?.(),
		},
		{
			id: "scroll.down",
			title: "Scroll down",
			scope: "scroll",
			keys: ["Space", "ArrowDown", "PageDown", "ArrowRight"],
			when: inScroll,
			run: () => scrollBy(1),
		},
		{
			id: "scroll.up",
			title: "Scroll up",
			scope: "scroll",
			keys: ["ArrowUp", "PageUp", "ArrowLeft"],
			when: inScroll,
			run: () => scrollBy(-1),
		},
	];
}

type When = () => boolean;
type FullscreenControl = { isOn: boolean; toggle: () => void; exit: () => void };
/** `name` is the label or the first words. */
type BookmarkTarget = { id: string; word: number; name: string };

export function bookmarkTargets(rows: readonly BookmarkRow[]): BookmarkTarget[] {
	return rows.map((row) => ({ id: row.id, word: row.word, name: row.label ?? row.firstLine }));
}

/** A serial's chapter opens its serial's page. */
export function bookDetailsHref(book: Pick<Book, "id" | "seriesId">): string {
	return book.seriesId != null
		? `/tabs/library/series/${book.seriesId}`
		: `/tabs/library/book/${book.id}`;
}

export function appearanceCommand(run: () => void, when?: When): Command {
	return {
		id: "reader.appearance",
		title: "Appearance",
		keywords: ["font", "theme", "size", "margins"],
		scope: "reader",
		keys: ["a"],
		when,
		run,
	};
}

export function contentsCommand(run: () => void, when: When): Command {
	return {
		id: "reader.annotations",
		title: "Contents and annotations",
		keywords: ["annotations", "toc", "chapters", "bookmarks", "glossary", "notes"],
		scope: "reader",
		keys: ["c"],
		when,
		run,
	};
}

export function nextBookmarkCommand(run: () => void, when: When): Command {
	return {
		id: "reader.bookmark.next",
		title: "Next bookmark",
		keywords: ["bookmarks", "jump"],
		scope: "reader",
		keys: ["Shift+B"],
		when,
		run,
	};
}

export function bookDetailsCommand(run: () => void, when?: When): Command {
	return {
		id: "reader.book-details",
		title: "Book details",
		keywords: ["info", "series"],
		scope: "reader",
		when,
		run,
	};
}

/** None where the platform has no fullscreen. */
export function fullscreenCommands(
	fullscreen: FullscreenControl | null,
	{ when, canEscape = when }: { when?: When; canEscape?: When } = {},
): Command[] {
	if (!fullscreen) return [];
	return [
		{
			id: "reader.fullscreen",
			title: fullscreen.isOn ? "Leave fullscreen" : "Fullscreen",
			keywords: ["full screen", "distraction", "focus"],
			scope: "reader",
			keys: ["f"],
			when,
			run: fullscreen.toggle,
		},
		{
			// Where the browser hands the page its Escape instead of leaving fullscreen itself.
			id: "reader.fullscreen-exit",
			title: "Leave fullscreen",
			scope: "reader",
			keys: ["Escape"],
			when: () => fullscreen.isOn && (canEscape?.() ?? true),
			inControls: true,
			isHiddenInPalette: true,
			run: fullscreen.exit,
		},
	];
}

/** The palette's jumps, found only by searching. */
export function goToCommands(
	chapters: readonly Pick<Chapter, "title" | "startWord">[],
	bookmarks: readonly BookmarkTarget[],
	goToWord: (word: number) => void,
	when: When,
): Command[] {
	return [
		...chapters.map((chapter, index) => ({
			id: `reader.chapter.${index}`,
			title: `Go to: ${chapter.title}`,
			keywords: ["chapter"],
			scope: "reader" as const,
			isSearchOnly: true,
			when,
			run: () => goToWord(chapter.startWord),
		})),
		...bookmarks.map((bookmark) => ({
			id: `reader.bookmark.go.${bookmark.id}`,
			title: `Go to bookmark: ${bookmark.name}`,
			keywords: ["bookmark"],
			scope: "reader" as const,
			isSearchOnly: true,
			when,
			run: () => goToWord(bookmark.word),
		})),
	];
}

export type ReaderActionInput = {
	hasContent: boolean;
	readerMode: "standard" | "rsvp";
	paginationStyle: PaginationStyle;
	/** E-ink locks the reader to pages. */
	canChangeLayout: boolean;
	setPaginationStyle: (style: PaginationStyle) => void;
	openSearch: () => void;
	openAppearance: () => void;
	openAnnotations: () => void;
	stepFontSize: (direction: 1 | -1) => void;
	/** Null where the platform can't read aloud. */
	readAloud: {
		title: string;
		isReady: boolean;
		toggle: () => void;
		/** Set while the view has left the word being spoken. */
		backToVoice: (() => void) | null;
	} | null;
	chapters: readonly Chapter[];
	goToWord: (word: number) => void;
	bookmarks: {
		isOnScreen: boolean;
		toggle: () => void;
		goToNext: () => void;
		/** In reading order. */
		list: readonly BookmarkTarget[];
	};
	openBookDetails: () => void;
	/** Null where the platform has no fullscreen. */
	fullscreen: FullscreenControl | null;
	/** Null in the Android app and where no window can open. */
	openMini: (() => void) | null;
};

/** The palette's Quick RSVP: run from its key press or click, which the window needs. */
export function miniCommand(openMini: () => void, hasContent: () => boolean): Command {
	return {
		id: "reader.mini",
		title: "Quick RSVP",
		keywords: ["pop-up", "picture in picture", "rsvp", "always on top", "player", "mini", "burst"],
		scope: "reader",
		when: hasContent,
		run: openMini,
	};
}

/** Reader actions for the palette; most have no key of their own. */
export function readerActionCommands(input: ReaderActionInput): Command[] {
	const hasContent = () => input.hasContent;
	const isStandard = () => input.hasContent && input.readerMode !== "rsvp";
	const commands: Command[] = [
		{
			id: "reader.search",
			title: "Search in book",
			keywords: ["find"],
			scope: "reader",
			keys: ["/"],
			when: hasContent,
			run: input.openSearch,
		},
		appearanceCommand(input.openAppearance),
		{
			id: "reader.font-bigger",
			title: "Larger text",
			keywords: ["font size", "zoom"],
			scope: "reader",
			keys: ["+", "="],
			run: () => input.stepFontSize(1),
		},
		{
			id: "reader.font-smaller",
			title: "Smaller text",
			keywords: ["font size", "zoom"],
			scope: "reader",
			keys: ["-"],
			run: () => input.stepFontSize(-1),
		},
		contentsCommand(input.openAnnotations, hasContent),
		{
			id: "reader.bookmark",
			title: input.bookmarks.isOnScreen ? "Remove bookmark here" : "Bookmark here",
			sheetTitle: "Add or remove bookmark",
			keywords: ["ribbon", "mark"],
			scope: "reader",
			keys: ["b"],
			when: hasContent,
			run: input.bookmarks.toggle,
		},
		nextBookmarkCommand(
			input.bookmarks.goToNext,
			() => hasContent() && input.bookmarks.list.length > 0,
		),
		{
			id: "reader.layout",
			title: input.paginationStyle === "page" ? "Layout: Scroll" : "Layout: Page",
			keywords: ["pagination", "layout", "mode"],
			scope: "reader",
			when: () => isStandard() && input.canChangeLayout,
			run: () => input.setPaginationStyle(input.paginationStyle === "page" ? "scroll" : "page"),
		},
		bookDetailsCommand(input.openBookDetails),
		...fullscreenCommands(input.fullscreen),
	];
	if (input.openMini) commands.push(miniCommand(input.openMini, hasContent));
	const readAloud = input.readAloud;
	if (readAloud) {
		const { backToVoice } = readAloud;
		commands.push(
			{
				id: "listen.toggle",
				title: readAloud.title,
				keywords: ["read aloud", "speech", "tts", "audio"],
				scope: "listen",
				keys: ["l"],
				when: () => readAloud.isReady,
				run: readAloud.toggle,
			},
			{
				id: "listen.back-to-voice",
				title: "Back to voice",
				keywords: ["read aloud", "follow"],
				scope: "listen",
				keys: ["v"],
				when: () => backToVoice !== null,
				run: () => backToVoice?.(),
			},
		);
	}
	commands.push(...goToCommands(input.chapters, input.bookmarks.list, input.goToWord, hasContent));
	return commands;
}
