import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";

const HINTS: Partial<Record<string, string>> = {
	rsvp: "This view flashes the book one word at a time. To listen to the book, turn on the Listen button at the top, then play.",
	page: "This view shows the book a page at a time. To listen to the book, use the Listen button at the top.",
};

/** Screen readers can't drive RSVP or page turns; read-aloud is the way to listen. */
export function ListenHint({ mode }: { mode: string }) {
	const hint = IS_READ_ALOUD_SUPPORTED ? HINTS[mode] : undefined;
	return hint ? <p className="sr-only">{hint}</p> : null;
}
