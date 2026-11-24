import { useCallback, useEffect, useRef, useState } from "react";
import { queryHooks } from "@/services/db/hooks";
import type { Playback } from "./use-playback";

export type RsvpRequest = { isPending: boolean; done: () => void };

/**
 * The route clears `?mode=rsvp` at once, before the book is up, so the
 * request is latched above the book until RSVP takes it.
 */
export function useRsvpRequest(isRsvpStart: boolean): RsvpRequest {
	const [isPending, setPending] = useState(isRsvpStart);
	useEffect(() => {
		if (isRsvpStart) setPending(true);
	}, [isRsvpStart]);
	const done = useCallback(() => setPending(false), []);
	return { isPending, done };
}

/**
 * As on the classic reader: the default reader mode RSVP opens the book in
 * RSVP once, and `?mode=rsvp` does so at open and on a reader already open.
 */
export function useRsvpStart(request: RsvpRequest, playback: Playback, isReady: boolean) {
	const { data: settings } = queryHooks.useSettings();
	const isSeeded = useRef(false);
	const { enterRsvp } = playback;
	const isRsvp = !!playback.rsvp;
	const { isPending, done } = request;

	useEffect(() => {
		if (!isReady || !settings) return;
		const isDefault = !isSeeded.current && settings.defaultReaderMode === "rsvp";
		isSeeded.current = true;
		if (!isDefault && !isPending) return;
		done();
		if (!isRsvp) enterRsvp();
	}, [isReady, settings, isPending, isRsvp, enterRsvp, done]);
}
