import { useEffect, useState } from "react";
import type { Book } from "@/services/db/schema";
import { buildPageMapFor, currentPageMap } from "@/services/page-maps";
import { log } from "@/utils/log";
import { readPdfPageLeads } from "../pages/pdf-pages";

export type PageLinking = { done: number; total: number };

/** Progress moves in twentieths: a count per page would re-render the reader and the live region a thousand times. */
const PROGRESS_STEPS = 20;

/**
 * Links a PDF's pages to its text when no current map exists: a PDF imported
 * before imports linked them, or whose text, file or tokenizer has changed
 * since. Null while there is nothing to link. Writes the map only.
 */
export function usePageLinking(book: Book & { filePath: string }): PageLinking | null {
	const [linking, setLinking] = useState<PageLinking | null>(null);
	const { id, filePath, originalSha256, contentRev, tokenizerVersion, wordCount } = book;
	useEffect(() => {
		if (wordCount <= 0) return;
		const abort = new AbortController();
		const show = (next: PageLinking | null) => {
			if (!abort.signal.aborted) setLinking(next);
		};
		let shownStep = -1;
		const progress = (done: number, total: number) => {
			const step = Math.floor((done * PROGRESS_STEPS) / total);
			if (step === shownStep) return;
			shownStep = step;
			show({ done, total });
		};
		void (async () => {
			const keyed = { id, filePath, originalSha256, contentRev, tokenizerVersion, wordCount };
			if (await currentPageMap(keyed)) return;
			if (abort.signal.aborted) return;
			show({ done: 0, total: 0 });
			const leads = await readPdfPageLeads(filePath, progress, abort.signal);
			if (leads) await buildPageMapFor(id, leads);
		})()
			.catch((err) => log.warn("page-maps", `linking the pages of ${id} failed:`, err))
			.finally(() => show(null));
		return () => abort.abort();
	}, [id, filePath, originalSha256, contentRev, tokenizerVersion, wordCount]);
	return linking;
}

export function PageLinkingStatus({ linking }: { linking: PageLinking | null }) {
	return (
		<div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
			<p
				role="status"
				data-testid="page-linking"
				className={
					linking
						? "rounded-full bg-background/90 px-3 py-1 text-muted-foreground text-sm shadow-sm ring-1 ring-border"
						: "sr-only"
				}
			>
				{linking &&
					(linking.total > 0
						? `Preparing pages ${linking.done} / ${linking.total}`
						: "Preparing pages")}
			</p>
		</div>
	);
}
