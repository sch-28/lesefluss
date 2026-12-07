import { type EqualRun, EqualRunSchema, type SerializedWordIndex } from "@lesefluss/core";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { AppDatabase } from "../adapter";
import { db } from "../index";
import { appendLongText, type LongTextExecutor, readLongText } from "../long-text";
import { deviceBookRevisions } from "../schema";

export type DeviceBookRevision = {
	bookId: string;
	contentRev: number;
	wordIndex: SerializedWordIndex | null;
	maps: EqualRun[][];
};

const MapsSchema = z.array(z.array(EqualRunSchema));
const SerializedWordIndexSchema = z.object({
	v: z.literal(2),
	byteOffsets: z.array(z.number().int().nonnegative()),
	breakBeforeMask: z.array(z.number().int()),
});

function parseJson<T>(raw: string | null, schema: z.ZodType<T>): T | null {
	if (raw === null) return null;
	try {
		const parsed = schema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

function executor(on: AppDatabase): LongTextExecutor {
	return {
		run: (q) => on.run(q),
		get: (q) => on.get(q) as Promise<unknown[] | undefined>,
	};
}

const rowId = (deviceId: string, bookId: string) => `${deviceId} ${bookId}`;

/** Unreadable maps or index come back empty, so translating through them refuses. */
export async function getDeviceBookRevision(
	deviceId: string,
	bookId: string,
): Promise<DeviceBookRevision | null> {
	const id = rowId(deviceId, bookId);
	const [row] = await db
		.select({ contentRev: deviceBookRevisions.contentRev, maps: deviceBookRevisions.maps })
		.from(deviceBookRevisions)
		.where(eq(deviceBookRevisions.id, id));
	if (!row) return null;
	const wordIndexJson = await readLongText(
		executor(db),
		deviceBookRevisions,
		deviceBookRevisions.wordIndex,
		deviceBookRevisions.id,
		id,
	);
	return {
		bookId,
		contentRev: row.contentRev,
		wordIndex: parseJson(wordIndexJson, SerializedWordIndexSchema),
		maps: parseJson(row.maps, MapsSchema) ?? [],
	};
}

export async function getDeviceRev(deviceId: string, bookId: string): Promise<number | null> {
	const [row] = await db
		.select({ contentRev: deviceBookRevisions.contentRev })
		.from(deviceBookRevisions)
		.where(eq(deviceBookRevisions.id, rowId(deviceId, bookId)));
	return row?.contentRev ?? null;
}

/** Whether any device rows `bookId` at `contentRev`, so an intake from it must keep that revision's index. */
export async function isBookOnDeviceAtRev(bookId: string, contentRev: number): Promise<boolean> {
	const [row] = await db
		.select({ id: deviceBookRevisions.id })
		.from(deviceBookRevisions)
		.where(
			and(eq(deviceBookRevisions.bookId, bookId), eq(deviceBookRevisions.contentRev, contentRev)),
		)
		.limit(1);
	return row !== undefined;
}

/**
 * The single-book device `deviceId` now holds `bookId` at `contentRev` and
 * nothing else, so its other row and this book's old index and maps go.
 * Other devices' rows stay until they are sent a book themselves.
 */
export async function recordDeviceBookRevision(
	deviceId: string,
	bookId: string,
	contentRev: number,
): Promise<void> {
	await db.delete(deviceBookRevisions).where(eq(deviceBookRevisions.deviceId, deviceId));
	await db.insert(deviceBookRevisions).values({
		id: rowId(deviceId, bookId),
		deviceId,
		bookId,
		contentRev,
		wordIndex: null,
		maps: "[]",
	});
}

/**
 * The multi-book device `deviceId` now holds `bookId` at `contentRev`, beside
 * its other books, written as word-list `streamVersion`; null when the stream
 * it was sent is not known.
 */
export async function recordMultiBookRevision(
	deviceId: string,
	bookId: string,
	contentRev: number,
	streamVersion: number | null,
): Promise<void> {
	await db.delete(deviceBookRevisions).where(eq(deviceBookRevisions.id, rowId(deviceId, bookId)));
	await db.insert(deviceBookRevisions).values({
		id: rowId(deviceId, bookId),
		deviceId,
		bookId,
		contentRev,
		wordIndex: null,
		maps: "[]",
		streamVersion,
	});
}

/** The word-list stream the multi-book device holds `bookId` in: null without a row, 1 for a row from before streams were kept. */
export async function getDeviceStreamVersion(
	deviceId: string,
	bookId: string,
): Promise<number | null> {
	const [row] = await db
		.select({ streamVersion: deviceBookRevisions.streamVersion })
		.from(deviceBookRevisions)
		.where(eq(deviceBookRevisions.id, rowId(deviceId, bookId)));
	if (!row) return null;
	return row.streamVersion ?? 1;
}

/**
 * Inside a revision intake from `fromRev` to `toRev`, for every device holding
 * the book: a row at `fromRev` keeps that revision's index and the new maps, a
 * row further behind appends the new maps to its own. A row's revision counts
 * back from the book's by the maps it holds, so another text of the same
 * revision (one map, no new number) steps the row back one. `heldIndexJson`
 * is the index of `fromRev`, read before the intake's transaction; without it
 * a row at `fromRev` stays unmappable.
 */
export async function carryDeviceBookRevisions(
	tx: AppDatabase,
	bookId: string,
	fromRev: number,
	toRev: number,
	heldIndexJson: string | null,
	maps: readonly (readonly EqualRun[])[],
): Promise<void> {
	const stepBack = maps.length - (toRev - fromRev);
	const rows = await tx
		.select({
			id: deviceBookRevisions.id,
			contentRev: deviceBookRevisions.contentRev,
			maps: deviceBookRevisions.maps,
		})
		.from(deviceBookRevisions)
		.where(eq(deviceBookRevisions.bookId, bookId));
	for (const row of rows) {
		if (row.contentRev > fromRev) continue;
		const earlierMaps = row.contentRev === fromRev ? [] : (parseJson(row.maps, MapsSchema) ?? []);
		await tx
			.update(deviceBookRevisions)
			.set({
				contentRev: row.contentRev - stepBack,
				maps: JSON.stringify([...earlierMaps, ...maps]),
			})
			.where(eq(deviceBookRevisions.id, row.id));
		if (row.contentRev === fromRev && heldIndexJson !== null) {
			await appendLongText(
				executor(tx),
				deviceBookRevisions,
				deviceBookRevisions.wordIndex,
				deviceBookRevisions.id,
				row.id,
				heldIndexJson,
			);
		}
	}
}

/**
 * An identity revision of the book: a device holding the text it keeps now
 * holds the new revision as is, so nothing is sent to it again; one further
 * behind gets a map per step that keeps every word.
 */
export async function advanceDeviceBookRevisionsIdentically(
	tx: AppDatabase,
	bookId: string,
	fromRev: number,
	toRev: number,
	identity: readonly EqualRun[],
): Promise<void> {
	const rows = await tx
		.select({
			id: deviceBookRevisions.id,
			contentRev: deviceBookRevisions.contentRev,
			maps: deviceBookRevisions.maps,
		})
		.from(deviceBookRevisions)
		.where(eq(deviceBookRevisions.bookId, bookId));
	const steps = Array.from({ length: toRev - fromRev }, () => identity);
	for (const row of rows) {
		if (row.contentRev > fromRev) continue;
		if (row.contentRev === fromRev) {
			await tx
				.update(deviceBookRevisions)
				.set({ contentRev: toRev })
				.where(eq(deviceBookRevisions.id, row.id));
			continue;
		}
		const earlierMaps = parseJson(row.maps, MapsSchema) ?? [];
		await tx
			.update(deviceBookRevisions)
			.set({ maps: JSON.stringify([...earlierMaps, ...steps]) })
			.where(eq(deviceBookRevisions.id, row.id));
	}
}
