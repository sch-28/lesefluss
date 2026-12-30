import { useReaderBack } from "./reader-back";
import type { SearchHitNav } from "./use-search-hits";

const off = () => {};
const IDLE = { isSelecting: false, isRsvp: false, isVoiceOn: false };

/** A page view has its search hits, then the browse, to leave before the book. */
export function usePageReaderBack(isBrowsing: boolean, leaveBrowse: () => void, nav: SearchHitNav) {
	useReaderBack(
		{ ...IDLE, isBrowsing, hasSearchHits: !!nav.hits },
		{ selection: off, search: nav.close, rsvp: off, voice: off, browse: leaveBrowse },
	);
}
