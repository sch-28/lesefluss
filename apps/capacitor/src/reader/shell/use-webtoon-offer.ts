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
 * page at a time turns out to be a webtoon. The offer stays until it is answered
 * (LESE-350: a timed toast closed under the reader's finger); leaving the book
 * without an answer offers it again next time. A layout the reader picked stays.
 */
export function useWebtoonOffer(bookId: string, renderer: PageRenderer | null, layout: PageLayout) {
	useEffect(() => {
		if (!renderer || layout !== "single" || offer.of(bookId) === "made") return;
		let isLive = true;
		const id = `webtoon-offer:${bookId}`;
		let isShown = false;
		const index = Math.floor(renderer.pageCount * SAMPLE_AT);
		renderer.measure(index).then(
			(size) => {
				if (!isLive || !isWebtoonPage(size) || offer.of(bookId) === "made") return;
				isShown = true;
				toast.info("These tall pages read best in Scroll.", {
					id,
					duration: Number.POSITIVE_INFINITY,
					action: {
						label: "Use Scroll",
						onClick: () => {
							offer.set(bookId, "made");
							setPageLayout(bookId, "scroll");
						},
					},
					secondAction: { label: "Not now", onClick: () => offer.set(bookId, "made") },
				});
			},
			() => {},
		);
		return () => {
			isLive = false;
			if (isShown) toast.dismiss(id);
		};
	}, [bookId, renderer, layout]);
}
