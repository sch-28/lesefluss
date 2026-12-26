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

/** A book's file opened while shown; a page book's positions count pages, so another count is refused as damaged. */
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
