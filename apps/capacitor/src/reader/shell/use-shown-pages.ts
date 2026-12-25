import { useEffect, useMemo } from "react";
import type { Book } from "@/services/db/schema";
import { croppedRenderer } from "../pages/cropped-renderer";
import type { PageRenderer } from "../pages/page-renderer";
import { rotatedRenderer } from "../pages/rotated-renderer";
import { usePageLinks } from "./use-page-links";
import { pageOptionsOf } from "./use-page-options";

/**
 * The open file's pages as the book shows them, trimmed and turned as its options say (the
 * same object until the file or those change), and what a tap on a link does.
 * `onPages` hears of each, and of null once they are gone.
 */
export function useShownPages<R extends PageRenderer | null>(
	file: R,
	book: Book,
	jumpTo: ((page: number) => void) | null,
	onPages?: (renderer: PageRenderer | null) => void,
) {
	const options = pageOptionsOf(book);
	const rotation = options.rotation ?? 0;
	const isCropped = options.cropMargins === true;
	const renderer = useMemo(
		() => (file ? rotatedRenderer(croppedRenderer(file, isCropped), rotation) : file) as R,
		[file, rotation, isCropped],
	);
	useEffect(() => {
		onPages?.(renderer);
		return () => onPages?.(null);
	}, [renderer, onPages]);
	return { renderer, rotation, ...usePageLinks(jumpTo) };
}
