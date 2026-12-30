import type { WordIndex } from "@lesefluss/core";
import { useEffect, useMemo, useRef } from "react";
import { useReadAloud } from "@/pages/reader/use-read-aloud";
import { useAmbienceBlock } from "@/services/ambience/use-ambience";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Chapter } from "@/services/db/schema";
import { speechFor } from "@/services/tts/voices";
import type { Decorations } from "../decorations/decorations";
import type { PositionController } from "../position/controller";
import { createVoiceBridge, type VoiceBridge } from "./playback-bridges";
import { useVoiceControls } from "./use-voice-controls";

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
	inRsvp: () => boolean;
};

export type Voice = ReturnType<typeof useVoice>;

/**
 * Read aloud, with the controller's voice owner holding the position:
 * it saves the spoken word, follows it on screen unless Follow the voice is off, and detaches on a
 * user scroll or turn. The hook itself never detaches, so its own save and detach callbacks stay
 * unused.
 */
export function useVoice(options: Options) {
	const { book, wordIndex, controller, decorations } = options;
	const { data: settings } = queryHooks.useSettings();
	const speech = useMemo(() => speechFor(settings, book.language), [settings, book.language]);
	const bridgeRef = useRef<VoiceBridge | null>(null);
	const moveRef = useRef<(word: number) => void>(() => {});
	const followsRef = useRef<() => boolean>(() => true);
	// RSVP shows the spoken word itself, and the hidden view must stay on it for RSVP's exit.
	followsRef.current = () => (settings?.ttsFollow ?? true) || options.inRsvp();
	const decorationsRef = useRef(decorations);
	decorationsRef.current = decorations;
	const activeRef = useRef<number | null>(null);
	const showActive = (word: number | null) => {
		activeRef.current = word;
		decorationsRef.current?.setActiveWord(word);
	};

	useEffect(() => {
		if (!controller) return;
		const bridge = createVoiceBridge(
			controller,
			(word) => moveRef.current(word),
			() => followsRef.current(),
		);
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
			const word = controller?.listenFrom() ?? book.wordPosition;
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
	const beforeStartRef = useRef(options.beforeStart);
	beforeStartRef.current = options.beforeStart;
	useAmbienceBlock("voice", status !== "off");
	useEffect(() => {
		// A resume reads on from the owner's word: the newest one must be in it first.
		if (status === "playing") beforeStartRef.current?.();
		const from = bridgeRef.current?.status(status, spokenWordRef.current) ?? null;
		if (status === "off") showActive(null);
		if (from !== null) readFromView();
	}, [status, readFromView, spokenWordRef]);
	useEffect(() => void decorations?.setActiveWord(activeRef.current), [decorations]);

	const controls = useVoiceControls(bridgeRef, readAloud);
	return { status, ...controls, speech, measuredWpm, sleepTimer, setSleepTimer };
}
