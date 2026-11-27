import { useEffect, useState } from "react";
import { reportPageViewFailed } from "@/services/telemetry/reader-events";
import { type PagesOpenError, PagesOpenFailure } from "../pages/page-errors";
import type { PageRenderer } from "../pages/page-renderer";
import { PAGE_VIEW_OPEN_MARK } from "../pages/page-view-mark";
import { openPdfPages } from "../pages/pdf-pages";

type Opened =
	| { status: "opening" }
	| { status: "open"; renderer: PageRenderer }
	| { status: "failed"; reason: PagesOpenError };

export function usePdfPages(filePath: string): Opened {
	const [opened, setOpened] = useState<Opened>({ status: "opening" });
	useEffect(() => {
		let isLive = true;
		let renderer: PageRenderer | null = null;
		setOpened({ status: "opening" });
		if (import.meta.env.DEV) performance.mark(PAGE_VIEW_OPEN_MARK);
		openPdfPages(filePath).then(
			(pages) => {
				if (!isLive) return void pages.close();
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
	}, [filePath]);
	return opened;
}
