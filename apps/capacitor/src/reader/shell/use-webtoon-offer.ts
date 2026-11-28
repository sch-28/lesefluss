import { useEffect } from "react";
import { toast } from "@/components/toast";
import { type PageLayout, setPageLayout } from "@/services/page-layout";
import { perBookChoice } from "@/services/per-book-choice";
import type { PageRenderer, PageSize } from "../pages/page-renderer";

/** A page this much taller than wide is a webtoon's, which reads best as one strip. */
const WEBTOON_ASPECT = 1.8;
/** Sampled from a third into the book, past a cover or a title page that may be shaped otherwise. */
const SAMPLE_AT = 0.3;

const offer = perBookChoice("webtoon-offer", ["none", "made"], "none");

export const isWebtoonPage = ({ width, height }: PageSize) => height > WEBTOON_ASPECT * width;

/**
 * Offers Scroll once per book on this device, when a page book that is read one
 * page at a time turns out to be a webtoon. A layout the reader picked stays.
 */
export function useWebtoonOffer(bookId: string, renderer: PageRenderer | null, layout: PageLayout) {
	useEffect(() => {
		if (!renderer || layout !== "single" || offer.of(bookId) === "made") return;
		let isLive = true;
		const index = Math.floor(renderer.pageCount * SAMPLE_AT);
		renderer.measure(index).then(
			(size) => {
				if (!isLive || !isWebtoonPage(size) || offer.of(bookId) === "made") return;
				offer.set(bookId, "made");
				toast.info("These tall pages read best in Scroll.", {
					action: { label: "Use Scroll", onClick: () => setPageLayout(bookId, "scroll") },
				});
			},
			() => {},
		);
		return () => {
			isLive = false;
		};
	}, [bookId, renderer, layout]);
}
