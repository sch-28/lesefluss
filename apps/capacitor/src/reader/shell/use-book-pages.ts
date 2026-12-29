import { useEffect, useState } from "react";
import { holdFingerprintQueue } from "@/services/connectors/storage-fingerprint-queue";
import { pageCountOf } from "@/services/page-books";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { openBookPages } from "../pages/open-pages";
import { type PagesOpenError, PagesOpenFailure, pagesOpenErrorOf } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import { PAGE_VIEW_OPEN_MARK } from "../pages/page-view-mark";
import type { PagesFile } from "../pages/pages-file";

type Opened =
	| { status: "opening" }
	| { status: "open"; renderer: PageRenderer }
	| { status: "failed"; reason: PagesOpenError };

/**
 * A book's file opened while shown. A page book's positions count pages, so a
 * file with another count is shown only once the book took it on.
 */
export function useBookPages(file: PagesFile, pageBook?: { wordCount: number }): Opened {
	const pageCount = pageBook && pageCountOf(pageBook);
	const [opened, setOpened] = useState<Opened>({ status: "opening" });
	useEffect(() => (file.isStreamed ? holdFingerprintQueue() : undefined), [file.isStreamed]);
	useEffect(() => {
		let isLive = true;
		let renderer: PageRenderer | null = null;
		setOpened({ status: "opening" });
		if (import.meta.env.DEV) performance.mark(PAGE_VIEW_OPEN_MARK);
		openBookPages(file).then(
			async (pages) => {
				if (!isLive) return void pages.close();
				if (pageCount !== undefined && pages.pageCount !== pageCount) {
					const other = (await file.otherPages?.(pages.pageCount)) ?? "damaged";
					if (!isLive || other !== "shown") void pages.close();
					if (!isLive) return;
					if (other === "damaged") {
						reportPageViewFailed("damaged");
						return setOpened({ status: "failed", reason: "damaged" });
					}
					// The book's new page count opens the file again.
					if (other === "adopted") return;
				}
				renderer = pages;
				setOpened({ status: "open", renderer: pages });
			},
			(err) => {
				const reason = err instanceof PagesOpenFailure ? err.reason : pagesOpenErrorOf(err);
				reportPageViewFailed(reason);
				if (isLive) setOpened({ status: "failed", reason });
			},
		);
		return () => {
			isLive = false;
			void renderer?.close();
		};
	}, [file, pageCount]);
	return opened;
}
