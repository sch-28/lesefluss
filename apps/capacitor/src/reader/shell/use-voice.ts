import type { WordIndex } from "@lesefluss/core";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { useReadAloud } from "@/pages/reader/use-read-aloud";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import { speechFor } from "@/services/tts/voices";
import type { Decorations } from "../decorations/decorations";
import type { PositionController } from "../position/controller";
import { createVoiceBridge, type VoiceBridge } from "./playback-bridges";

type Options = {
	book: Book;
	text: string;
	wordIndex: WordIndex;
	chapters: readonly Chapter[];
	cover: string | null;
	controller: PositionController | undefined;
	decorations: Decorations | null;
	onFurthestRead?: (sessionId: string, word: number | null) => void;
	/** Another reader of this book hands its newest word over before the voice reads its start. */
	beforeStart?: () => void;
};

export type Voice = ReturnType<typeof useVoice>;

/**
 * Read aloud as the legacy reader runs it, with the controller's voice owner holding the position:
 * it saves the spoken word, follows it on screen and detaches on a user scroll or turn. The hook
 * itself never detaches, so its own save and detach callbacks stay unused.
 */
export function useVoice(options: Options) {
	const { book, wordIndex, controller, decorations } = options;
	const { data: settings } = queryHooks.useSettings();
	const speech = useMemo(() => speechFor(settings, book.language), [settings, book.language]);
	const bridgeRef = useRef<VoiceBridge | null>(null);
	const moveRef = useRef<(word: number) => void>(() => {});
	const decorationsRef = useRef(decorations);
	decorationsRef.current = decorations;
	const activeRef = useRef<number | null>(null);
	const showActive = (word: number | null) => {
		activeRef.current = word;
		decorationsRef.current?.setActiveWord(word);
	};

	useEffect(() => {
		if (!controller) return;
		const bridge = createVoiceBridge(controller, (word) => moveRef.current(word));
		bridgeRef.current = bridge;
		return () => {
			bridge.stop();
			bridgeRef.current = null;
		};
	}, [controller]);

	const readAloud = useReadAloud({
		bookId: book.id,
		contentRev: book.contentRev,
		content: options.text,
		wordIndex,
		chapters: options.chapters,
		title: book.title,
		author: book.author,
		cover: options.cover,
		language: book.language,
		speech,
		getStartWord() {
			options.beforeStart?.();
			// The view's word, not a browse anchor: starting ends browse there.
			const word = controller?.kept().word ?? book.wordPosition;
			return word >= wordIndex.wordCount - 1 ? 0 : word;
		},
		getViewWord: () => controller?.word() ?? null,
		onWord(word) {
			bridgeRef.current?.spoken(word);
			showActive(word);
		},
		onSavePosition: () => {},
		onStopWhileDetached: () => {},
		onBeforeStart: () => bridgeRef.current?.starting(),
		onBackToVoice: () => {},
		onFurthestRead: options.onFurthestRead,
	});
	moveRef.current = (word) => void readAloud.moveTo(word);
	const { status, readFromView, spokenWordRef, measuredWpm, sleepTimer, setSleepTimer } = readAloud;
	const { toggle, stop: stopSpeech, skip: skipSpeech } = readAloud;
	const beforeStartRef = useRef(options.beforeStart);
	beforeStartRef.current = options.beforeStart;
	useEffect(() => {
		// A resume reads on from the owner's word: the newest one must be in it first.
		if (status === "playing") beforeStartRef.current?.();
		const from = bridgeRef.current?.status(status, spokenWordRef.current) ?? null;
		if (status === "off") showActive(null);
		if (from !== null) readFromView();
	}, [status, readFromView, spokenWordRef]);
	useEffect(() => {
		decorations?.setActiveWord(activeRef.current);
	}, [decorations]);

	// Stops at once: the position is the view's again before anything else takes it.
	const stop = useCallback(() => {
		bridgeRef.current?.stop();
		stopSpeech();
	}, [stopSpeech]);
	const skip = (direction: 1 | -1) => {
		bridgeRef.current?.skipping();
		skipSpeech(direction);
	};
	return { status, toggle, stop, skip, speech, measuredWpm, sleepTimer, setSleepTimer };
}
