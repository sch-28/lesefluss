import { useEffect, useMemo } from "react";
import type { Book } from "@/services/db/schema";
import type { PageRenderer } from "../pages/page-renderer";
import { rotatedRenderer } from "../pages/rotated-renderer";
import { usePageLinks } from "./use-page-links";
import { pageOptionsOf } from "./use-page-options";

/**
 * The open file's pages as the book shows them, turned by its rotation (the same
 * object until the file or the turn changes), and what a tap on a link does.
 * `onPages` hears of each, and of null once they are gone.
 */
export function useShownPages<R extends PageRenderer | null>(
	file: R,
	book: Book,
	jumpTo: ((page: number) => void) | null,
	onPages?: (renderer: PageRenderer | null) => void,
) {
	const rotation = pageOptionsOf(book).rotation ?? 0;
	const renderer = useMemo(
		() => (file ? rotatedRenderer(file, rotation) : file) as R,
		[file, rotation],
	);
	useEffect(() => {
		onPages?.(renderer);
		return () => onPages?.(null);
	}, [renderer, onPages]);
	return { renderer, rotation, ...usePageLinks(jumpTo) };
}
