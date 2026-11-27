/**
 * useReadingSession — thin wrapper around `SessionTracker` that subscribes
 * lifecycle signals (visibility, App state, isReading, RSVP isPlaying) and
 * persistence side-effects. All state-machine logic lives in
 * `session-tracker.ts` (pure, testable).
 *
 * One logical sitting per (bookId, mode). On bookId/mode change the prior
 * tracker is finalized and a new one is constructed. Activity signals from
 * the reader views feed `markActivity` so we don't depend on position polling
 * alone — long-paragraph reading no longer triggers spurious idle flush.
 */
import { App as CapacitorApp } from "@capacitor/app";
import { hasOpenOverlay } from "@lesefluss/ui/overlay-back";
import { useCallback, useEffect, useRef } from "react";
import { readingSessionKeys, statsKeys } from "../../services/db/hooks/query-keys";
import { queries } from "../../services/db/queries";
import { queryClient } from "../../services/query-client";
import { sittingCarries } from "../../services/reading-sessions/carry";
import { onSessionsDeleted } from "../../services/reading-sessions/deleted";
import { persistRow } from "../../services/reading-sessions/persist";
import {
	closeVisit,
	openVisit,
	recordSitting,
} from "../../services/reading-sessions/summary-store";
import { deleteServerSession } from "../../services/sync";
import { publishSessionTick } from "../../test-hooks/reader";
import { log } from "../../utils/log";
import { FOCAL_FONT_MULTIPLIER } from "./focal-font";
import {
	type DebugSnapshot,
	POLL_MS,
	type ReadingSessionMode,
	SessionTracker,
} from "./session-tracker";

export type { DebugSnapshot, ReadingSessionMode } from "./session-tracker";

type Args = {
	bookId: string;
	mode: ReadingSessionMode;
	/** Reader mounted with content loaded. Coarse-grained "the user is
	 *  on this reader page" signal; finer-grained pause/resume is handled by
	 *  visibility/App state and RSVP isPlaying. */
	isReading: boolean;
	/** When mode === 'rsvp', true while the engine is playing. Passing false
	 *  pauses the session immediately rather than waiting for soft idle. */
	rsvpIsPlaying?: boolean;
	/** Returns the current word position. */
	getPosition: () => number;
	/** RSVP dial setting (persisted as wpmAvg for RSVP sessions). */
	wpmSetting?: number;
	/** The reader's font size; an RSVP sitting stores its word size instead (see `TrackerOpts.getFontSize`). */
	fontSize?: number;
	/** See `TrackerOpts.onFurthestRead`. */
	onFurthestRead?: (sessionId: string, word: number | null) => void;
	/** Reading goes on in another window (Quick RSVP): it counts while this tab is hidden. */
	isPlayingElsewhere?: boolean;
	/** See `TrackerOpts.countsWords`. */
	countsWords?: boolean;
};

type Return = {
	/** Reader views call this on any user interaction (scroll, page turn,
	 *  RSVP word advance, tap). Keeps the session alive past the soft idle
	 *  threshold without depending on position deltas. */
	markActivity: () => void;
	/** Snapshot reader for the on-screen debug badge. Returns null when no
	 *  tracker is mounted (book hasn't loaded yet). */
	getDebugSnapshot: () => DebugSnapshot | null;
	/** See `SessionTracker.getLiveRate`; null when no tracker is mounted. */
	getLiveRate: () => number | null;
	/** Ends the current sitting; the next reading activity opens a new one at
	 *  the then-current position. */
	endSession: () => void;
	/** See `SessionTracker.rewindTo`. */
	rewindSession: (pos: number) => void;
	/** See `SessionTracker.discard`. */
	discardSession: () => void;
	/** See `SessionTracker.backfill`. */
	backfillSession: (span: { from: number; to: number; activeMs: number }) => void;
};

/**
 * A discarded sitting's row was reading the user disowned (undone browsing), so
 * it goes everywhere. Server first, as for a manual delete: a local-only delete
 * would come back on the next pull. If the server call fails the row stays in
 * both places rather than drifting apart.
 */
function removeRow(sessionId: string): void {
	deleteServerSession(sessionId)
		.then(() => queries.deleteReadingSession(sessionId))
		.then(() => {
			queryClient.invalidateQueries({ queryKey: statsKeys.all });
			queryClient.invalidateQueries({ queryKey: readingSessionKeys.all });
		})
		.catch((err) => log.warn("reading-session", "discarded row kept, delete failed:", err));
}

export function useReadingSession({
	bookId,
	mode,
	isReading,
	rsvpIsPlaying,
	getPosition,
	wpmSetting,
	fontSize,
	onFurthestRead,
	isPlayingElsewhere = false,
	countsWords = true,
}: Args): Return {
	const trackerRef = useRef<SessionTracker | null>(null);
	const getPositionRef = useRef(getPosition);
	getPositionRef.current = getPosition;
	const wpmRef = useRef(wpmSetting);
	wpmRef.current = wpmSetting;
	const fontSizeRef = useRef(fontSize);
	fontSizeRef.current = fontSize;
	const onFurthestReadRef = useRef(onFurthestRead);
	onFurthestReadRef.current = onFurthestRead;

	// Construct a tracker per (bookId, mode). Prior tracker is finalized so
	// the row for the previous sitting is written before we open a new one.
	// `wpmSetting` is read via a ref so dial changes inside a sitting don't
	// tear down the session.
	useEffect(() => {
		trackerRef.current?.finalize();
		trackerRef.current = new SessionTracker({
			bookId,
			mode,
			getPosition: () => getPositionRef.current(),
			getWpmSetting: () => wpmRef.current ?? null,
			// Bound to this tracker's mode: a mode switch re-renders with the new mode before the
			// cleanup finalizes the old sitting.
			getFontSize: () => {
				const size = fontSizeRef.current;
				if (size === undefined) return null;
				return mode === "rsvp" ? size * FOCAL_FONT_MULTIPLIER : size;
			},
			persist: persistRow,
			remove: removeRow,
			onFurthestRead: (sessionId, word) => onFurthestReadRef.current?.(sessionId, word),
			// The summary sheet and its share card count words and speed, which a page sitting has none of.
			onFinalized: countsWords ? recordSitting : undefined,
			carry: sittingCarries,
			// RSVP keeps playing under its speed popover; its sittings follow playback instead.
			isOverlayOpen: mode === "rsvp" ? undefined : hasOpenOverlay,
			countsWords,
		});
		return () => {
			trackerRef.current?.finalize();
			trackerRef.current = null;
		};
	}, [bookId, mode, countsWords]);

	// One visit per reader mount, not per (bookId, mode): switching modes keeps one summary.
	useEffect(() => {
		openVisit();
		return closeVisit;
	}, []);

	// `isReading` && (RSVP not paused) → reading.
	useEffect(() => {
		const reading = isReading && (mode !== "rsvp" || rsvpIsPlaying !== false);
		trackerRef.current?.setReading(reading);
	}, [isReading, rsvpIsPlaying, mode]);

	const isPlayingElsewhereRef = useRef(isPlayingElsewhere);
	isPlayingElsewhereRef.current = isPlayingElsewhere;
	const applyForegroundRef = useRef<() => void>(() => {});

	// Lifecycle union: document visibility AND Capacitor App active.
	useEffect(() => {
		let docVisible = document.visibilityState !== "hidden";
		let appActive = true;
		const apply = () =>
			trackerRef.current?.setForeground((docVisible && appActive) || isPlayingElsewhereRef.current);
		applyForegroundRef.current = apply;
		apply();

		const onVis = () => {
			docVisible = document.visibilityState !== "hidden";
			apply();
		};
		document.addEventListener("visibilitychange", onVis);

		const appListenerPromise = CapacitorApp.addListener("appStateChange", ({ isActive }) => {
			appActive = isActive;
			apply();
		});

		return () => {
			document.removeEventListener("visibilitychange", onVis);
			void appListenerPromise
				.then((handle) => handle.remove())
				.catch((err) => log.error("reading-session", "appStateChange cleanup failed:", err));
		};
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: re-applies the foreground on its change
	useEffect(() => {
		applyForegroundRef.current();
	}, [isPlayingElsewhere]);

	useEffect(() => onSessionsDeleted((ids) => trackerRef.current?.forgetDeleted(ids)), []);

	// Periodic tick. Wall-clock-guarded against suspension inside the tracker.
	useEffect(() => {
		const interval = setInterval(() => {
			trackerRef.current?.tick();
			if (import.meta.env.DEV) publishSessionTick();
		}, POLL_MS);
		return () => clearInterval(interval);
	}, []);

	const markActivity = useCallback(() => {
		trackerRef.current?.markActivity();
		if (isPlayingElsewhereRef.current) trackerRef.current?.tickIfDue();
	}, []);

	const getDebugSnapshot = useCallback(() => {
		return trackerRef.current?.getDebugSnapshot() ?? null;
	}, []);

	const getLiveRate = useCallback(() => trackerRef.current?.getLiveRate() ?? null, []);

	const endSession = useCallback(() => {
		trackerRef.current?.finalize();
	}, []);

	const rewindSession = useCallback((pos: number) => {
		trackerRef.current?.rewindTo(pos);
	}, []);

	const backfillSession = useCallback((span: { from: number; to: number; activeMs: number }) => {
		trackerRef.current?.backfill(span);
	}, []);

	const discardSession = useCallback(() => {
		trackerRef.current?.discard();
	}, []);

	return {
		markActivity,
		getDebugSnapshot,
		getLiveRate,
		endSession,
		rewindSession,
		backfillSession,
		discardSession,
	};
}
