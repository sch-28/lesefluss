import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, writeTransaction } from "../index";
import { type DictionaryRow, dictionaries, dictionaryWords } from "../schema";

export type NewDictionaryWord = { key: string; word: string | null; offset: number; size: number };

/** SQLite caps one statement at 999 parameters; five a row keeps well under. */
const ROWS_PER_INSERT = 180;

export async function getDictionaries(): Promise<DictionaryRow[]> {
	return db
		.select()
		.from(dictionaries)
		.where(eq(dictionaries.status, "ready"))
		.orderBy(asc(dictionaries.sortOrder), asc(dictionaries.createdAt));
}

export type DictionaryWordHit = {
	dictionaryId: string;
	key: string;
	word: string | null;
	offset: number;
	size: number;
};

/** The words of enabled, ready dictionaries that fold to one of `keys`. */
export async function findDictionaryWords(
	keys: readonly string[],
	limit: number,
): Promise<DictionaryWordHit[]> {
	if (keys.length === 0) return [];
	return db
		.select({
			dictionaryId: dictionaries.id,
			key: dictionaryWords.key,
			word: dictionaryWords.word,
			offset: dictionaryWords.offset,
			size: dictionaryWords.size,
		})
		.from(dictionaryWords)
		.innerJoin(dictionaries, eq(dictionaries.wordsKey, dictionaryWords.dictionaryKey))
		.where(
			and(
				inArray(dictionaryWords.key, [...keys]),
				eq(dictionaries.status, "ready"),
				eq(dictionaries.enabled, true),
			),
		)
		.orderBy(asc(dictionaryWords.offset))
		.limit(limit);
}

export async function findReadyDictionary(name: string, wordCount: number): Promise<string | null> {
	const [row] = await db
		.select({ id: dictionaries.id })
		.from(dictionaries)
		.where(
			and(
				eq(dictionaries.status, "ready"),
				eq(dictionaries.name, name),
				eq(dictionaries.wordCount, wordCount),
			),
		)
		.limit(1);
	return row?.id ?? null;
}

/** Added last in the list, still `importing` until its words are in. */
export async function addImportingDictionary(
	row: Omit<DictionaryRow, "sortOrder" | "status" | "enabled" | "wordsKey">,
): Promise<void> {
	await writeTransaction(async (tx) => {
		const [last] = await tx
			.select({
				order: sql<number | null>`max(${dictionaries.sortOrder})`.as("max_order"),
				key: sql<number | null>`max(${dictionaries.wordsKey})`.as("max_key"),
			})
			.from(dictionaries);
		await tx.insert(dictionaries).values({
			...row,
			sortOrder: (last?.order ?? -1) + 1,
			wordsKey: (last?.key ?? 0) + 1,
			status: "importing",
			enabled: true,
		});
	});
}

/** One batch in one transaction, so a crash keeps whole batches only. */
export async function addDictionaryWords(
	dictionaryId: string,
	words: readonly NewDictionaryWord[],
): Promise<void> {
	await writeTransaction(async (tx) => {
		const [row] = await tx
			.select({ key: dictionaries.wordsKey })
			.from(dictionaries)
			.where(eq(dictionaries.id, dictionaryId));
		if (!row) throw new Error(`No dictionary ${dictionaryId}`);
		for (let i = 0; i < words.length; i += ROWS_PER_INSERT) {
			await tx
				.insert(dictionaryWords)
				.values(words.slice(i, i + ROWS_PER_INSERT).map((w) => ({ dictionaryKey: row.key, ...w })));
		}
	});
}

export async function markDictionaryReady(id: string): Promise<void> {
	await db.update(dictionaries).set({ status: "ready" }).where(eq(dictionaries.id, id));
}

/** Out of the list and every lookup at once, before its words are deleted batch by batch. */
export async function markDictionaryRemoving(id: string): Promise<void> {
	await db.update(dictionaries).set({ status: "removing" }).where(eq(dictionaries.id, id));
}

export async function updateDictionary(
	id: string,
	patch: Partial<Pick<DictionaryRow, "enabled" | "sourceLang">>,
): Promise<void> {
	await db.update(dictionaries).set(patch).where(eq(dictionaries.id, id));
}

const DELETE_BATCH = 20_000;
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * In batches: millions of words in one statement would hold the single connection,
 * reading-position saves included. The row goes last, so a crash midway leaves it
 * for the start-up clean-up to finish.
 */
export async function deleteDictionaryRows(id: string): Promise<void> {
	const [row] = await db
		.select({ key: dictionaries.wordsKey })
		.from(dictionaries)
		.where(eq(dictionaries.id, id));
	if (!row) return;
	for (;;) {
		const left = await db
			.select({ key: dictionaryWords.dictionaryKey })
			.from(dictionaryWords)
			.where(eq(dictionaryWords.dictionaryKey, row.key))
			.limit(1);
		if (left.length === 0) break;
		await db.run(
			sql`DELETE FROM ${dictionaryWords} WHERE rowid IN (SELECT rowid FROM ${dictionaryWords} WHERE ${dictionaryWords.dictionaryKey} = ${row.key} LIMIT ${DELETE_BATCH})`,
		);
		await breathe();
	}
	await db.delete(dictionaries).where(eq(dictionaries.id, id));
}

/** `unfinished`: an import or a removal a crash cut short. */
export async function getDictionaryIds(): Promise<{ ready: string[]; unfinished: string[] }> {
	const rows = await db
		.select({ id: dictionaries.id, status: dictionaries.status })
		.from(dictionaries);
	return {
		ready: rows.filter((r) => r.status === "ready").map((r) => r.id),
		unfinished: rows.filter((r) => r.status !== "ready").map((r) => r.id),
	};
}
