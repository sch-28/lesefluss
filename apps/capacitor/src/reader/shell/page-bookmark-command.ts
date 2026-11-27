import type { Command } from "@/commands/registry";
import type { PageBookmarks } from "./use-page-bookmarks";

/** B in page view, as on text: toggles the shown page's bookmark while no sheet or popover holds the keys. */
export function pageBookmarkCommand(bookmarks: PageBookmarks, isFree: () => boolean): Command {
	return {
		id: "reader.bookmark",
		title: bookmarks.isOnScreen ? "Remove bookmark here" : "Bookmark here",
		sheetTitle: "Add or remove bookmark",
		keywords: ["ribbon", "mark"],
		scope: "reader",
		keys: ["b"],
		when: () => !!bookmarks.toggle && isFree(),
		run: () => bookmarks.toggle?.(),
	};
}
