import { useBackHandler } from "@/hooks/use-back-handler";

export type BackState = {
	isSelecting: boolean;
	hasSearchHits: boolean;
	isRsvp: boolean;
	isVoiceOn: boolean;
	isBrowsing: boolean;
};

export type BackStep = "selection" | "search" | "rsvp" | "voice" | "browse";

/**
 * What Android back leaves first; null leaves the book, which saves its kept
 * word. The sheets and the search take back themselves while they are open.
 */
export function backStep(s: BackState): BackStep | null {
	if (s.isSelecting) return "selection";
	if (s.hasSearchHits) return "search";
	if (s.isRsvp) return "rsvp";
	if (s.isVoiceOn) return "voice";
	if (s.isBrowsing) return "browse";
	return null;
}

export function useLabsReaderBack(state: BackState, leave: Record<BackStep, () => void>) {
	const step = backStep(state);
	useBackHandler(step !== null, () => {
		if (step) leave[step]();
	});
}
