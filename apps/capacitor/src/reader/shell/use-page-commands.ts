import { useRouter } from "@tanstack/react-router";
import { type Command, useRegisterCommands } from "@/commands/registry";
import { bookDetailsHref } from "@/pages/reader/commands";
import type { Book } from "@/services/db/schema";
import type { Direction } from "../pages/page-zoom";
import type { PageNav } from "./layout-views/pages";
import type { BookOutline } from "./outline";
import { type PageActions, pageActionCommands } from "./page-action-commands";
import { pageBookmarkCommand } from "./page-bookmark-command";
import { pageKeyCommands } from "./page-key-commands";
import type { PageBookmarks } from "./use-page-bookmarks";
import type { PageSheets } from "./use-page-sheets";

/** The keys and palette actions of a page view. */
export function usePageCommands(
	on: {
		book: Book;
		/** Null until the pages opened. */
		view: PageNav | null;
		outline: BookOutline;
		sheets: Pick<PageSheets, "open" | "isFree">;
		bookmarks: PageBookmarks;
		search: { commands: Command[] };
		drawing: { isOn: boolean };
		fullscreen: PageActions["fullscreen"];
		/** Contents has something to list. */
		hasSheet: boolean;
	},
	shown: { isScroll: boolean; direction: Direction; shownEnd: number },
) {
	const router = useRouter();
	const { book, view, sheets, bookmarks, drawing } = on;
	useRegisterCommands([
		pageBookmarkCommand(bookmarks, () => sheets.isFree),
		// Before the actions: Escape closes the search before it leaves fullscreen.
		...on.search.commands,
		...pageActionCommands({
			isFree: () => sheets.isFree && !drawing.isOn,
			open: sheets.open,
			hasContents: on.hasSheet,
			chapters: on.outline.chapters,
			bookmarks,
			goToWord: view?.api.goToWord,
			shownEnd: shown.shownEnd,
			openBookDetails: () => void router.navigate({ href: bookDetailsHref(book) }),
			fullscreen: on.fullscreen,
		}),
		...pageKeyCommands({ isOpen: !!view, isDrawing: drawing.isOn, ...shown }),
	]);
}
