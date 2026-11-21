import { App as CapacitorApp } from "@capacitor/app";
import type { QueryClient } from "@tanstack/react-query";
import { refreshAfterLeaving } from "../../pages/reader/leave-invalidation";
import { requestSyncPush, writeBookPosition } from "../../pages/reader/position-write";
import { nextPositionRevision, type PositionRow } from "../../services/db/queries/books";
import {
	clearPendingPosition,
	readPendingPosition,
	recoverPendingWord,
} from "../../services/pending-position";
import { onMissedPosition } from "../../services/position-revisions";
import { BookRenderer } from "../book-renderer";
import type { ImageLoader } from "../dom/render-section";
import { createGraceRegistry } from "../grace-registry";
import type { BookModel } from "../model/book-model";
import { createPositionController, type PositionController } from "../position/controller";
import { createSaveWriter } from "../position/save-writer";
import { createExternalFollow, type ExternalFollow } from "./external-follow";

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
};

export type SessionInput = {
	book: SessionBook;
	model: () => BookModel;
	loadImage: ImageLoader;
	queryClient: QueryClient;
	now?: () => number;
};

/**
 * Everything one open book needs, outside React: the renderer, the controller
 * and its writer. A double mount within the grace period gets the same session,
 * so a stale seed of the second mount is never applied.
 */
function openSession({ book, model, loadImage, queryClient, now = Date.now }: SessionInput) {
	const renderer = new BookRenderer(model(), { loadImage });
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
		onWritten(word) {
			follow?.written(word);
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
		now,
	});
	if (recovered !== null && pending)
		writer.save(recovered, "recovered", { at: pending.at, stamp: pending.stamp });

	const stopMissed = onMissedPosition((bookId, row) => {
		if (bookId === book.id) follow?.consider(row, false);
	});
	const stopSuspendFlush = onSuspend(() => void controller.flush());

	const session: ReaderSession & { hold(): () => void; dispose(): void } = {
		renderer,
		controller,
		considerRow: (row) => follow?.consider(row, true),
		setOnWritten(next) {
			onWritten = next;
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
			stopSuspendFlush();
			void controller.dispose().finally(() => renderer.dispose());
		},
	};
	return session;
}

/** Close, bfcache, a tab switch or an app suspend can end the page without an unmount. */
function onSuspend(flush: () => void): () => void {
	const onVisibility = () => {
		if (document.visibilityState === "hidden") flush();
	};
	window.addEventListener("pagehide", flush);
	document.addEventListener("visibilitychange", onVisibility);
	const pause = CapacitorApp.addListener("pause", flush);
	return () => {
		window.removeEventListener("pagehide", flush);
		document.removeEventListener("visibilitychange", onVisibility);
		void pause.then((handle) => handle.remove()).catch(() => {});
	};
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
