import { useEffect, useState } from "react";
import { pageCountOf } from "@/services/page-books";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { openBookPages } from "../pages/open-pages";
import { type PagesOpenError, PagesOpenFailure } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import { PAGE_VIEW_OPEN_MARK } from "../pages/page-view-mark";

type Opened =
	| { status: "opening" }
	| { status: "open"; renderer: PageRenderer }
	| { status: "failed"; reason: PagesOpenError };

/**
 * The pages of a kept original, opened for as long as the caller shows them. A page
 * book's positions count its pages, so a file with another count is refused as damaged.
 */
export function useBookPages(filePath: string, pageBook?: { wordCount: number }): Opened {
	const pageCount = pageBook && pageCountOf(pageBook);
	const [opened, setOpened] = useState<Opened>({ status: "opening" });
	useEffect(() => {
		let isLive = true;
		let renderer: PageRenderer | null = null;
		setOpened({ status: "opening" });
		if (import.meta.env.DEV) performance.mark(PAGE_VIEW_OPEN_MARK);
		openBookPages(filePath).then(
			(pages) => {
				if (!isLive) return void pages.close();
				if (pageCount !== undefined && pages.pageCount !== pageCount) {
					void pages.close();
					reportPageViewFailed("damaged");
					return setOpened({ status: "failed", reason: "damaged" });
				}
				renderer = pages;
				setOpened({ status: "open", renderer: pages });
			},
			(err) => {
				const reason = err instanceof PagesOpenFailure ? err.reason : "unreadable";
				reportPageViewFailed(reason);
				if (isLive) setOpened({ status: "failed", reason });
			},
		);
		return () => {
			isLive = false;
			void renderer?.close();
		};
	}, [filePath, pageCount]);
	return opened;
}
