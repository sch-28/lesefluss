import { useEffect, useState } from "react";
import type { Book } from "@/services/db/schema";
import { buildPageMapFor, currentPageMap, type PageMap } from "@/services/page-maps";
import { log } from "@/utils/log";
import { readPdfPageLeads } from "../pages/pdf-page-leads";

export type PageLinking = { done: number; total: number };

/** The progress while linking, and the map: undefined until known, null when the pages could not be linked. */
export type PageLinks = { linking: PageLinking | null; map: PageMap | null | undefined };

/** Progress moves in twentieths: a count per page would re-render the reader and the live region a thousand times. */
const PROGRESS_STEPS = 20;

/**
 * Links a PDF's pages to its text when no current map exists: a PDF imported
 * before imports linked them, or whose text, file or tokenizer has changed
 * since. Null while there is nothing to link. Writes the map only.
 */
export function usePageLinking(book: Book & { filePath: string }): PageLinks {
	const [linking, setLinking] = useState<PageLinking | null>(null);
	const [map, setMap] = useState<PageMap | null | undefined>(undefined);
	const { id, filePath, originalSha256, contentRev, tokenizerVersion, wordCount } = book;
	useEffect(() => {
		setMap(wordCount > 0 ? undefined : null);
		if (wordCount <= 0) return;
		const abort = new AbortController();
		const show = (next: PageLinking | null) => {
			if (!abort.signal.aborted) setLinking(next);
		};
		const found = (next: PageMap | null) => {
			if (!abort.signal.aborted) setMap(next);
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
			const stored = await currentPageMap(keyed);
			if (stored || abort.signal.aborted) return found(stored);
			show({ done: 0, total: 0 });
			const leads = await readPdfPageLeads(filePath, progress, abort.signal);
			found(leads ? await buildPageMapFor(id, leads) : null);
		})()
			.catch((err) => {
				log.warn("page-maps", `linking the pages of ${id} failed:`, err);
				found(null);
			})
			.finally(() => show(null));
		return () => abort.abort();
	}, [id, filePath, originalSha256, contentRev, tokenizerVersion, wordCount]);
	return { linking, map };
}
