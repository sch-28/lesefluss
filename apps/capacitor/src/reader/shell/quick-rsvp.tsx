import { tokenizerVersionOf } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useRegisterCommands } from "@/commands/registry";
import { toast } from "@/components/toast";
import { focalLetterColorFor, useTheme } from "@/contexts/theme-context";
import { useAutoSaveSettings } from "@/hooks/use-auto-save-settings";
import { closeMini, isMiniAvailable, openMini } from "@/pages/mini/open-mini";
import { type MiniFollow, useMiniFollow } from "@/pages/mini/use-mini-follow";
import { miniCommand } from "@/pages/reader/commands";
import { registerPositionFlush } from "@/services/position-flush";
import { onSuspend } from "./on-suspend";
import type { ReaderSession } from "./reader-session";
import { useRsvpSettings } from "./rsvp-settings";
import type { Playback } from "./use-playback";
import { usePlayingElsewhere } from "./use-playing-elsewhere";
import type { RenderedBookProps } from "./use-reader-session";

export type QuickRsvp = MiniFollow & { wpm: number; open: () => void };

/**
 * The Quick RSVP window on the new reader. The window reports and the
 * controller saves, as a move the reader commits to; a word the window showed
 * after its last save is saved when the reader leaves or the page hides.
 */
export function useQuickRsvp(
	session: ReaderSession | null,
	{ book, text, wordIndex }: RenderedBookProps,
	playback: Playback,
	onActivity: () => void,
): QuickRsvp {
	const controller = session?.controller;
	const settings = useRsvpSettings();
	const { theme } = useTheme();
	const focalColor = focalLetterColorFor(settings.focalLetterColor, theme);
	const { updateSetting } = useAutoSaveSettings();
	const isOwnSave = useRef(false);
	const unsavedShown = useRef<number | null>(null);
	const takenOver = useRef<number | null>(null);
	const playbackRef = useRef(playback);
	playbackRef.current = playback;

	// The reader's RSVP holds the position and ignores a navigate, so a window
	// that plays on takes the position from it and the reader leaves RSVP.
	const save = useCallback(
		(word: number) => {
			unsavedShown.current = null;
			takenOver.current = null;
			isOwnSave.current = true;
			try {
				if (playbackRef.current.rsvp) playbackRef.current.exitRsvp();
				controller?.navigate(word, "rsvp");
			} finally {
				isOwnSave.current = false;
			}
		},
		[controller],
	);
	const saveShown = useCallback(() => {
		const word = unsavedShown.current;
		if (word !== null && word !== controller?.word()) save(word);
	}, [save, controller]);

	const mini = useMiniFollow({
		bookId: book.id,
		getStart: (host) => ({
			bookId: book.id,
			title: book.title,
			content: text,
			wordIndex: host === "pip" ? wordIndex : null,
			tokenizerVersion: tokenizerVersionOf(book.tokenizerVersion),
			contentRev: book.contentRev,
			startWord: controller?.word() ?? book.wordPosition,
			settings,
			focalColor,
			appearance:
				host === "popup"
					? {
							htmlClass: document.documentElement.className,
							htmlStyle: document.documentElement.getAttribute("style") ?? "",
							bodyClass: document.body.className,
						}
					: null,
		}),
		getStopWord: () => controller?.word() ?? book.wordPosition,
		// The window echoes a takeover back as shown; that word is the reader's own.
		onShown: (word) => {
			unsavedShown.current = word === takenOver.current ? null : word;
		},
		onSave: (word) => {
			save(word);
			onActivity();
		},
		onWpm: (wpm) => updateSetting("wpm", wpm),
		settings,
		focalColor,
	});

	// Layout cleanups run before the passive ones: the word is saved before the
	// window is told where to stop and before the session's leave flushes.
	useLayoutEffect(() => saveShown, [saveShown]);
	useEffect(() => onSuspend(saveShown), [saveShown]);
	useEffect(() => registerPositionFlush(() => saveShown()), [saveShown]);
	const { beforeStart } = playback;
	useEffect(() => {
		beforeStart.current = saveShown;
		return () => {
			beforeStart.current = null;
		};
	}, [beforeStart, saveShown]);

	const miniTakeover = mini.takeover;
	const takeover = useCallback(
		(word: number) => {
			unsavedShown.current = null;
			takenOver.current = word;
			miniTakeover(word);
		},
		[miniTakeover],
	);
	useEffect(() => {
		if (!controller) return;
		const stopMoves = controller.subscribe((word) => {
			if (!isOwnSave.current) takeover(word);
		});
		const stopBrowse = controller.onBrowse((event) => {
			if (event.kind === "enter") takeover(event.anchor);
		});
		return () => {
			stopMoves();
			stopBrowse();
		};
	}, [controller, takeover]);
	const isPlayingHere = !!playback.rsvp || playback.voice.status === "playing";
	useEffect(() => {
		if (isPlayingHere && controller) takeover(controller.word());
	}, [isPlayingHere, controller, takeover]);

	const { exitRsvp } = playback;
	const stopVoice = playback.voice.stop;
	const open = useCallback(() => {
		exitRsvp();
		stopVoice();
		controller?.readFromHere();
		void openMini(book.id).then((isOpen) => {
			if (!isOpen) toast.error("The browser didn't open Quick RSVP. Allow pop-ups for this site.");
		});
	}, [book.id, controller, exitRsvp, stopVoice]);
	usePlayingElsewhere(session, mini.isPlayingNow, mini.isPlaying);
	useRegisterCommands(isMiniAvailable() ? [miniCommand(open, () => !!controller)] : []);
	return { ...mini, open, wpm: settings.wpm };
}

/** In flow above the text, as on the classic reader: it must not cover the chapter heading. */
export function MiniBanner({ mini }: { mini: QuickRsvp }) {
	if (!mini.isAttached) return null;
	return (
		<div
			className="flex shrink-0 items-center justify-center gap-2.5 whitespace-nowrap border-border border-b bg-card px-3 py-1.5 text-sm" // ui-rules-allow: off-grid-spacing -- the classic reader's banner, kept as it is (LESE-215)
			data-testid="mini-banner"
		>
			{mini.isPlaying ? (
				<span className="size-2 rounded-full bg-[var(--goal-met)]" />
			) : (
				<span className="size-2 rounded-xs bg-muted-foreground" />
			)}
			<span>
				{mini.isPlaying ? `Playing in Quick RSVP · ${mini.wpm} wpm` : "Paused in Quick RSVP"}
			</span>
			<Button variant="outline" size="sm" onClick={closeMini}>
				Bring back here
			</Button>
		</div>
	);
}
