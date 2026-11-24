import type { PositionWrite, PositionWriteInput } from "../../pages/reader/position-write";
import { isOwnRevision } from "../../services/position-revisions";
import { publishSaveFinished } from "../../test-hooks/reader";
import type { SaveWriter } from "../position/save-writer";

/** The revisions a session's own writes were stamped with, as against those of this device's other writers. */
export function trackStamps(bookId: string, write: (input: PositionWriteInput) => PositionWrite) {
	const mine = new Set<number>();
	let newest = 0;
	let lastWord: number | null = null;
	const isFromElsewhereOnDevice = (rev: number) =>
		rev > newest && !mine.has(rev) && isOwnRevision(bookId, rev);
	return {
		write(input: PositionWriteInput): PositionWrite {
			const started = write(input);
			if (import.meta.env.DEV) void started.outcome.then(publishSaveFinished, publishSaveFinished);
			mine.add(started.stamp);
			newest = Math.max(newest, started.stamp);
			return started;
		},
		/** The writer, noting each save handed to it and each lowered revision of its stamps. */
		watch: (writer: SaveWriter): SaveWriter => ({
			...writer,
			save(word, source, read) {
				lastWord = word;
				writer.save(word, source, read);
			},
			lowered(from, to) {
				mine.add(to);
				if (newest === from) newest = to;
				return writer.lowered(from, to);
			},
		}),
		/** Newer than every write this session started, by another writer on this device: a chapter
		 * picked in book detail, or a visit after the one the cached seed came from (§17 L5c). */
		isFromElsewhereOnDevice,
		/** Another device's row, or this device's newer one: no echo of this session's writes. */
		isOthers: (rev: number) => !isOwnRevision(bookId, rev) || isFromElsewhereOnDevice(rev),
		/** The word of the newest save this session handed to its writer, or null before its first. */
		lastWord: () => lastWord,
	};
}

export type SessionStamps = Omit<ReturnType<typeof trackStamps>, "write" | "watch">;
