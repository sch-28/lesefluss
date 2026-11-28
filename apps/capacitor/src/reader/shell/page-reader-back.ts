import { useLabsReaderBack } from "./reader-back";

const off = () => {};
const IDLE = { isSelecting: false, hasSearchHits: false, isRsvp: false, isVoiceOn: false };

/** A page view has only the browse to leave before the book. */
export function usePageReaderBack(isBrowsing: boolean, leaveBrowse: () => void) {
	useLabsReaderBack(
		{ ...IDLE, isBrowsing },
		{ selection: off, search: off, rsvp: off, voice: off, browse: leaveBrowse },
	);
}
