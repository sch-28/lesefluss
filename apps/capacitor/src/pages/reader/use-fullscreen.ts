import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "../../components/toast";
import { FINE_POINTER_QUERY, useMediaQuery } from "../../hooks/use-media-query";
import { queryHooks } from "../../services/db/hooks";
import { IS_READER_WINDOW_SUPPORTED } from "../../services/reader-window";

/** Some browsers deliver the Escape keydown just after the exit it caused. */
const EXIT_ESCAPE_WINDOW_MS = 150;

let lastExitAt = Number.NEGATIVE_INFINITY;

/** The browser's fullscreen on the web, immersive mode (hidden system bars) in the Android app. */
export function isFullscreenSupported(): boolean {
	if (Capacitor.isNativePlatform()) return IS_READER_WINDOW_SUPPORTED;
	return typeof document !== "undefined" && !!document.fullscreenEnabled;
}

/** An Escape that belongs to fullscreen and must not also leave RSVP. */
export function isFullscreenEscape(now = performance.now()): boolean {
	return document.fullscreenElement != null || now - lastExitAt < EXIT_ESCAPE_WINDOW_MS;
}

export type Fullscreen = {
	isFullscreen: boolean;
	/** The header leaves the screen: it slides back in at the top edge, or on a tap where touch has no such edge. */
	hidesHeader: boolean;
	/** Touch: a tap on the book brings the header back with the bars (LESE-373). */
	revealsOnTap: boolean;
	toggle: () => void;
	exit: () => void;
};

/**
 * Fullscreen for the reader. `onExit` runs on every exit, whoever started it
 * (F, Esc, the browser's own control), since the browser may keep the Escape
 * keydown to itself.
 */
export function useFullscreen({ onExit }: { onExit: () => void }): Fullscreen {
	const browser = useBrowserFullscreen({ onExit });
	const immersive = useImmersive({ onExit });
	const isFinePointer = useMediaQuery(FINE_POINTER_QUERY);
	if (IS_READER_WINDOW_SUPPORTED)
		return { ...immersive, hidesHeader: immersive.isFullscreen, revealsOnTap: true };
	return { ...browser, hidesHeader: browser.isFullscreen, revealsOnTap: !isFinePointer };
}

/**
 * The choice is a device setting, kept for the next book; the reader route
 * hides and shows the bars from it (see useReaderWindow).
 */
function useImmersive({ onExit }: { onExit: () => void }) {
	const { data: settings } = queryHooks.useSettings();
	const { mutate: save } = queryHooks.useSaveSettings();
	const isFullscreen = settings?.readerFullscreen ?? false;
	const onExitRef = useRef(onExit);
	onExitRef.current = onExit;
	const set = useCallback(
		(on: boolean) => {
			if (!on) onExitRef.current();
			save({ readerFullscreen: on });
		},
		[save],
	);
	const toggle = useCallback(() => set(!isFullscreen), [set, isFullscreen]);
	const exit = useCallback(() => {
		if (isFullscreen) set(false);
	}, [set, isFullscreen]);
	return { isFullscreen, toggle, exit };
}

/** Site permissions, an embedding page or a policy can refuse although the browser supports it. */
async function enterFullscreen() {
	try {
		await document.documentElement.requestFullscreen();
	} catch {
		toast.info("Your browser doesn't allow fullscreen here.", { id: "fullscreen-refused" });
	}
}

function useBrowserFullscreen({ onExit }: { onExit: () => void }) {
	const [isFullscreen, setIsFullscreen] = useState(
		() => typeof document !== "undefined" && document.fullscreenElement != null,
	);
	const onExitRef = useRef(onExit);
	onExitRef.current = onExit;

	useEffect(() => {
		const onChange = () => {
			const isNow = document.fullscreenElement != null;
			if (!isNow) {
				lastExitAt = performance.now();
				onExitRef.current();
			}
			setIsFullscreen(isNow);
		};
		document.addEventListener("fullscreenchange", onChange);
		return () => {
			document.removeEventListener("fullscreenchange", onChange);
			// Leaving the reader leaves fullscreen: the rest of the app has no way out of it.
			if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
		};
	}, []);

	const toggle = useCallback(() => {
		if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
		else void enterFullscreen();
	}, []);

	const exit = useCallback(() => {
		if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
	}, []);

	return { isFullscreen, toggle, exit };
}

const HIDE_DELAY_MS = 1500;

/**
 * Mockup B: the bar slides in while the pointer is at the top edge or on the
 * bar, and leaves 1.5 s after the pointer does, unless a menu it opened is up.
 */
export function useRevealOnHover(isActive: boolean, hasOpenMenu: () => boolean) {
	const [isRevealed, setIsRevealed] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	const clear = useCallback(() => {
		if (timerRef.current) clearTimeout(timerRef.current);
		timerRef.current = null;
	}, []);

	const reveal = useCallback(() => {
		clear();
		setIsRevealed(true);
	}, [clear]);

	const hideSoon = useCallback(() => {
		clear();
		const tryHide = () => {
			if (hasOpenMenu()) timerRef.current = setTimeout(tryHide, HIDE_DELAY_MS);
			else setIsRevealed(false);
		};
		timerRef.current = setTimeout(tryHide, HIDE_DELAY_MS);
	}, [clear, hasOpenMenu]);

	useEffect(() => {
		if (!isActive) {
			clear();
			setIsRevealed(false);
		}
	}, [isActive, clear]);

	useEffect(() => clear, [clear]);

	return { isRevealed: isActive && isRevealed, reveal, hideSoon };
}
