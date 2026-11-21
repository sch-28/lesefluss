import type { QueryClient } from "@tanstack/react-query";
import { refreshAfterLeaving } from "../../pages/reader/leave-invalidation";
import { requestSyncPush, writeBookPosition } from "../../pages/reader/position-write";
import { nextPositionRevision, type PositionRow } from "../../services/db/queries/books";
import {
	clearPendingPosition,
	readPendingPosition,
	recoverPendingWord,
} from "../../services/pending-position";
import { onLoweredRevision, onMissedPosition } from "../../services/position-revisions";
import { tapReaderSeed } from "../../test-hooks/reader";
import { BookRenderer } from "../book-renderer";
import type { ImageLoader, ImageSize } from "../dom/render-section";
import { createGraceRegistry } from "../grace-registry";
import type { BookModel } from "../model/book-model";
import { createPositionController, type PositionController } from "../position/controller";
import { createSaveWriter } from "../position/save-writer";
import { createExternalFollow, type ExternalFollow } from "./external-follow";
import { onSuspend } from "./on-suspend";

/** The book row as the reader opens it. */
export type SessionBook = {
	id: string;
	seriesId: string | null;
	wordPosition: number;
	updatedAt: number;
	lastRead: number | null;
	contentRev: number;
};

export type ReaderSession = {
	renderer: BookRenderer;
	controller: PositionController;
	/** A row the book query brought; the reader decides whose position wins. */
	considerRow(row: PositionRow): void;
	/** Called after each landed save, e.g. the BLE push to a paired device. */
	setOnWritten(onWritten: ((word: number) => void) | null): void;
	setIsPlayingElsewhere(isPlaying: () => boolean): () => void;
};

export type SessionInput = {
	book: SessionBook;
	model: () => BookModel;
	loadImage: ImageLoader;
	imageSize?: ImageSize;
	releaseImages?: () => void;
	queryClient: QueryClient;
	now?: () => number;
};

/**
 * Everything one open book needs, outside React: the renderer, the controller
 * and its writer. A double mount within the grace period gets the same session,
 * so a stale seed of the second mount is never applied.
 */
function openSession({ book, model, queryClient, now = Date.now, ...images }: SessionInput) {
	const renderer = new BookRenderer(model(), images);
	const wordCount = renderer.model.wordChars.length;
	const pending = readPendingPosition(book.id);
	const recovered = recoverPendingWord(
		book.wordPosition,
		book.lastRead ?? 0,
		book.contentRev,
		wordCount,
		pending,
	);
	clearPendingPosition(book.id);

	let onWritten: ((word: number) => void) | null = null;
	let follow: ExternalFollow | null = null;
	let isPlayingElsewhere: (() => boolean) | null = null;
	let holds = 0;
	const writer = createSaveWriter({
		bookId: book.id,
		seriesId: book.seriesId,
		contentRev: book.contentRev,
		baseRev: book.updatedAt,
		persistedWord: book.wordPosition,
		write: (input) => writeBookPosition(queryClient, input),
		stampAt: nextPositionRevision,
		now,
		onWritten(word, source) {
			follow?.written(word, source);
			onWritten?.(word);
			requestSyncPush();
		},
		onStale: (row) => follow?.consider(row, true),
	});
	const controller = createPositionController({
		word: recovered ?? book.wordPosition,
		wordCount,
		writer,
		now,
	});
	follow = createExternalFollow({
		bookId: book.id,
		wordCount,
		seenRev: book.updatedAt,
		durableWord: book.wordPosition,
		controller,
		writer,
		isShown: () => holds > 0,
		isPlayingElsewhere: () => isPlayingElsewhere?.() ?? false,
		now,
	});
	if (recovered !== null && pending)
		writer.save(recovered, "recovered", { at: pending.at, stamp: pending.stamp });

	const stopMissed = onMissedPosition((bookId, row) => {
		if (bookId === book.id) follow?.consider(row, false);
	});
	const stopLowered = onLoweredRevision((bookId, from, to) => {
		if (bookId === book.id) follow?.lowered(from, to);
	});
	const stopSuspendFlush = onSuspend(() => void controller.flush());

	const session: ReaderSession & { hold(): () => void; dispose(): void } = {
		renderer,
		controller,
		considerRow(row) {
			if (import.meta.env.DEV && tapReaderSeed(book.id, row, controller)) return;
			follow?.consider(row, true);
		},
		setOnWritten(next) {
			onWritten = next;
		},
		setIsPlayingElsewhere(next) {
			isPlayingElsewhere = next;
			return () => {
				if (isPlayingElsewhere === next) isPlayingElsewhere = null;
			};
		},
		hold() {
			holds++;
			let held = true;
			return () => {
				if (held) holds--;
				held = false;
			};
		},
		dispose() {
			stopMissed();
			stopLowered();
			stopSuspendFlush();
			void controller.dispose().finally(() => renderer.dispose());
			images.releaseImages?.();
		},
	};
	return session;
}

const sessions = createGraceRegistry<ReturnType<typeof openSession>>((session) =>
	session.dispose(),
);

export const sessionKey = (
	bookId: string,
	contentRev: number,
	textLength: number,
	markupLength: number,
) => `${bookId}:${contentRev}:${textLength}:${markupLength}`;

/**
 * The session for `key`, opened on first use. `leave` ends this hold: it saves
 * what the controller holds back, pushes it to sync and refreshes the library
 * once it landed; the session itself lives on through the grace period.
 */
export function acquireReaderSession(
	key: string,
	input: SessionInput,
): { session: ReaderSession; leave: () => void } {
	const { value, release } = sessions.acquire(key, () => openSession(input));
	const unhold = value.hold();
	const openedAt = value.controller.word();
	return {
		session: value,
		leave() {
			unhold();
			const moved = value.controller.word() !== openedAt;
			const landed = value.controller.flush();
			if (moved) requestSyncPush(0);
			refreshAfterLeaving(input.queryClient, input.book.id, landed, { isSaving: moved });
			release();
		},
	};
}

export const peekReaderSession = (key: string): ReaderSession | undefined => sessions.peek(key);
