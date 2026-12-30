import {
	inflateStream,
	readZipDirectory,
	readZipEntry,
	streamZipEntry,
	type ZipEntry,
} from "@lesefluss/book-import/utils/zip";
import { formatBytes } from "../../utils/format-bytes";
import { vacuumDb } from "../db";
import {
	addDictionaryWords,
	addImportingDictionary,
	deleteDictionaryRows,
	findReadyDictionary,
	markDictionaryReady,
	type NewDictionaryWord,
} from "../db/queries/dictionaries";
import type { DictionaryFiles } from "../db/schema";
import type { OriginalsBackend } from "../originals/paths";
import { languageFromName } from "./language";
import {
	DICTZIP_HEAD_BYTES,
	dictzipReader,
	isGzip,
	parseDictzip,
	type RangeSource,
} from "./stardict/dictzip";
import { DICTIONARY_LIMITS, DictionaryError, refuse } from "./stardict/errors";
import {
	archiveKindOf,
	type FileRole,
	isUnreadableArchive,
	pickBundle,
	roleOf,
} from "./stardict/files";
import { readIdx, readSyn } from "./stardict/idx";
import { type Ifo, parseIfo } from "./stardict/ifo";
import { lookupKey } from "./stardict/key";
import { readTar } from "./stardict/tar";
import { dictionaryIdOfFile, storeChunks, storeWriter } from "./store";

const utf8 = new TextEncoder();

export type DictionaryImportProgress = { phase: "copying" | "words"; fraction: number };

export type DictionaryImportOptions = {
	store: OriginalsBackend;
	freeBytes: () => Promise<number | null>;
	signal?: AbortSignal;
	onProgress?: (progress: DictionaryImportProgress) => void;
	/** The dictionary's own name, once its description is read. */
	onName?: (name: string) => void;
	now?: () => number;
};

const MAX_IMPORT_MS = 10 * 60 * 1000;
const WORD_BATCH = 5000;

/** Each part as the parser needs it; the definitions are already in the store. */
type Gathered = {
	ifo: Uint8Array;
	idx: Uint8Array;
	syn: Uint8Array | null;
	dict: { name: string; role: FileRole };
};

type Context = Required<Omit<DictionaryImportOptions, "signal" | "onName">> & {
	id: string;
	signal?: AbortSignal;
	checkTime: () => void;
	checkCancel: () => void;
};

const MEMBER_CAPS: Partial<Record<FileRole, number>> = {
	ifo: DICTIONARY_LIMITS.ifoBytes,
	idx: DICTIONARY_LIMITS.idxBytes,
	idxGz: DICTIONARY_LIMITS.idxBytes,
	syn: DICTIONARY_LIMITS.synBytes,
};

function capOf(name: string): number {
	const role = roleOf(name);
	return (role && MEMBER_CAPS[role]) ?? DICTIONARY_LIMITS.dictBytes;
}

function refuseSize(name: string, size: number): void {
	if (size <= capOf(name)) return;
	refuse(roleOf(name) === "ifo" ? "DESCRIPTION_DAMAGED" : "TOO_LARGE");
}

/** The stored name of the definitions: a `.dict.dz` that turns out to be plain gzip is renamed later. */
const dictFileName = (id: string, role: FileRole) =>
	role === "dict" ? `${id}.dict` : `${id}.dict.dz`;

/**
 * The space an import may take before it is done: the definitions as stored,
 * the words in the database at about five times the word list, and for an archive
 * what it may unpack to. An estimate, so the refusal names it as "about"; once the
 * .ifo gives the word counts, `wordRowsBytes` checks again.
 */
function neededBytes(files: readonly File[]): number {
	let needed = 0;
	for (const file of files) {
		const role = roleOf(file.name);
		if (archiveKindOf(file.name)) needed += file.size * 4;
		else if (role === "idx" || role === "syn") needed += file.size * 5;
		else if (role === "idxGz") needed += file.size * 15;
		else if (role === "dict" || role === "dictDz") needed += file.size;
	}
	return needed;
}

/** Measured in SQLite: about 40 bytes a row and its indexes, plus the key twice. */
const ROW_OVERHEAD_BYTES = 40;

const wordRowsBytes = (ifo: Ifo, gathered: Gathered): number =>
	(ifo.wordCount + (ifo.synWordCount ?? 0)) * ROW_OVERHEAD_BYTES +
	2 * (gathered.idx.byteLength + (gathered.syn?.byteLength ?? 0));

async function ensureSpace(needed: number, freeBytes: () => Promise<number | null>) {
	const free = await freeBytes();
	if (free !== null && free < needed) {
		throw new DictionaryError(
			"NOT_ENOUGH_SPACE",
			`Not enough free space: this dictionary needs about ${formatBytes(needed)}, ${formatBytes(Math.max(0, free))} are free.`,
		);
	}
}

const isDiskFull = (err: unknown) =>
	/SQLITE_FULL|database or disk is full/i.test(err instanceof Error ? err.message : String(err));

async function gunzip(
	bytes: Uint8Array,
	maxBytes: number,
	damaged: DictionaryError,
): Promise<Uint8Array> {
	const inflated = inflateStream(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream(), "gzip");
	const parts: Uint8Array[] = [];
	let length = 0;
	for await (const chunk of streamChunks(inflated, damaged)) {
		length += chunk.byteLength;
		if (length > maxBytes) throw new DictionaryError("TOO_LARGE");
		parts.push(chunk);
	}
	const out = new Uint8Array(length);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.byteLength;
	}
	return out;
}

const wordList = (bytes: Uint8Array, role: FileRole | null) =>
	role === "idxGz"
		? gunzip(bytes, DICTIONARY_LIMITS.idxBytes, new DictionaryError("WORDLIST_DAMAGED"))
		: Promise.resolve(bytes);

async function* fileChunks(
	file: Blob,
	onRead?: (bytes: number) => void,
): AsyncGenerator<Uint8Array> {
	let read = 0;
	for await (const chunk of streamChunks(file.stream(), new DictionaryError("READ_FAILED"))) {
		read += chunk.byteLength;
		onRead?.(read);
		yield chunk;
	}
}

function streamOf(chunks: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array<ArrayBuffer>> {
	return new ReadableStream<Uint8Array<ArrayBuffer>>({
		async pull(controller) {
			const next = await chunks.next();
			if (next.done) controller.close();
			else controller.enqueue(next.value as Uint8Array<ArrayBuffer>);
		},
		async cancel() {
			await chunks.return(undefined);
		},
	});
}

async function* streamChunks(stream: ReadableStream<Uint8Array>, damaged: DictionaryError) {
	const reader = stream.getReader();
	try {
		for (;;) {
			let next: ReadableStreamReadResult<Uint8Array>;
			try {
				next = await reader.read();
			} catch {
				throw damaged;
			}
			if (next.done) return;
			yield next.value;
		}
	} finally {
		void reader.cancel().catch(() => undefined);
	}
}

async function* rangeChunks(source: RangeSource, size: number): AsyncGenerator<Uint8Array> {
	for (let offset = 0; offset < size; offset += 1024 * 1024) {
		yield await source.read(offset, Math.min(1024 * 1024, size - offset));
	}
}

async function readFile(file: File): Promise<Uint8Array> {
	try {
		return new Uint8Array(await file.arrayBuffer());
	} catch {
		throw new DictionaryError("READ_FAILED");
	}
}

async function gatherLoose(files: readonly File[], ctx: Context): Promise<Gathered> {
	const bundle = pickBundle(files);
	for (const file of [bundle.ifo, bundle.idx, bundle.dict, bundle.syn]) {
		if (file) refuseSize(file.name, file.size);
	}
	const ifo = await readFile(bundle.ifo);
	const idx = await wordList(await readFile(bundle.idx), roleOf(bundle.idx.name));
	const syn = bundle.syn ? await readFile(bundle.syn) : null;
	const role = roleOf(bundle.dict.name) as FileRole;
	const name = dictFileName(ctx.id, role);
	const total = bundle.dict.size;
	await storeChunks(ctx.store, fileChunks(bundle.dict), name, {
		maxBytes: DICTIONARY_LIMITS.dictBytes,
		signal: ctx.signal,
		checkTime: ctx.checkTime,
		onBytes: (bytes) => ctx.onProgress({ phase: "copying", fraction: bytes / Math.max(1, total) }),
	});
	return { ifo, idx, syn, dict: { name, role } };
}

const ZIP_CODES: Record<string, DictionaryError["code"]> = {
	COMIC_DAMAGED: "ARCHIVE_DAMAGED",
	COMIC_ENCRYPTED: "ARCHIVE_ENCRYPTED",
	COMIC_UNSUPPORTED: "UNPACK_FIRST",
	IMPORT_TOO_LARGE: "TOO_LARGE",
};

async function zipErrors<T>(read: () => Promise<T>): Promise<T> {
	try {
		return await read();
	} catch (err) {
		const code = err instanceof Error ? ZIP_CODES[err.message] : undefined;
		throw code ? new DictionaryError(code) : err;
	}
}

async function gatherZip(file: File, ctx: Context): Promise<Gathered> {
	let read = 0;
	const source = {
		size: file.size,
		async read(offset: number, length: number) {
			ctx.checkCancel();
			const bytes = new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
			read += bytes.byteLength;
			ctx.onProgress({ phase: "copying", fraction: Math.min(1, read / Math.max(1, file.size)) });
			return bytes;
		},
	};
	const entries = await zipErrors(() => readZipDirectory(source));
	const bundle = pickBundle(entries);
	const member = (entry: ZipEntry) =>
		zipErrors(() => readZipEntry(source, entry, undefined, capOf(entry.name)));
	for (const entry of [bundle.ifo, bundle.idx, bundle.syn])
		if (entry) refuseSize(entry.name, entry.size);
	const ifo = await member(bundle.ifo);
	const idx = await wordList(await member(bundle.idx), roleOf(bundle.idx.name));
	const syn = bundle.syn ? await member(bundle.syn) : null;
	const role = roleOf(bundle.dict.name) as FileRole;
	const name = dictFileName(ctx.id, role);
	await zipErrors(() =>
		storeChunks(ctx.store, streamZipEntry(source, bundle.dict, DICTIONARY_LIMITS.dictBytes), name, {
			maxBytes: DICTIONARY_LIMITS.dictBytes,
			signal: ctx.signal,
			checkTime: ctx.checkTime,
		}),
	);
	return { ifo, idx, syn, dict: { name, role } };
}

/**
 * A tar is read in one pass, so every candidate part is kept until the walk
 * ends: the small ones in memory, definitions straight into the store.
 */
async function gatherTar(file: File, gzipped: boolean, ctx: Context): Promise<Gathered> {
	const raw = streamOf(
		fileChunks(file, (bytes) => {
			// Skipped members never reach the visitor's checks; a big one would outlast Cancel.
			ctx.checkCancel();
			ctx.onProgress({ phase: "copying", fraction: bytes / Math.max(1, file.size) });
		}),
	);
	const stream = gzipped ? inflateStream(raw, "gzip") : raw;

	const small: Array<{ name: string; bytes: Uint8Array }> = [];
	const stored: Array<{ name: string; stored: string; role: FileRole }> = [];
	let inMemory = 0;
	let ifoCount = 0;
	const memoryCap =
		DICTIONARY_LIMITS.idxBytes + DICTIONARY_LIMITS.synBytes + DICTIONARY_LIMITS.ifoBytes;

	let openWriter: { abort(): Promise<unknown> } | null = null;
	try {
		await readTar(stream, async (name, size) => {
			ctx.checkCancel();
			ctx.checkTime();
			const role = roleOf(name);
			if (!role) return null;
			if (role === "ifo" && ++ifoCount > 1) refuse("MORE_THAN_ONE");
			refuseSize(name, size);
			if (role === "dict" || role === "dictDz") {
				const storedName = `${ctx.id}.t${stored.length}`;
				const writer = await storeWriter(ctx.store, {
					maxBytes: DICTIONARY_LIMITS.dictBytes,
					signal: ctx.signal,
					checkTime: ctx.checkTime,
				});
				openWriter = writer;
				let written = 0;
				const done = async () => {
					await writer.finish(storedName);
					openWriter = null;
					stored.push({ name, stored: storedName, role });
				};
				if (size === 0) await done();
				return async (chunk) => {
					await writer.write(chunk);
					written += chunk.byteLength;
					if (written === size) await done();
				};
			}
			inMemory += size;
			if (inMemory > memoryCap) refuse("TOO_LARGE");
			const bytes = new Uint8Array(size);
			small.push({ name, bytes });
			let at = 0;
			return (chunk) => {
				bytes.set(chunk, at);
				at += chunk.byteLength;
			};
		});
	} catch (err) {
		await (openWriter as { abort(): Promise<unknown> } | null)?.abort();
		throw err;
	}

	const bundle = pickBundle([...small, ...stored]);
	const bytesOf = (part: { name: string }) =>
		(small.find((s) => s.name === part.name)?.bytes ?? null) as Uint8Array | null;
	const ifo = bytesOf(bundle.ifo);
	const idxBytes = bytesOf(bundle.idx);
	const dictPart = stored.find((s) => s.name === bundle.dict.name);
	if (!ifo || !idxBytes || !dictPart) return refuse("MISSING_FILES");
	const name = dictFileName(ctx.id, dictPart.role);
	await ctx.store.rename(dictPart.stored, name);
	// They carry the dictionary's id, so the start-up clean-up would keep them.
	for (const part of stored) if (part !== dictPart) await ctx.store.remove(part.stored);
	return {
		ifo,
		idx: await wordList(idxBytes, roleOf(bundle.idx.name)),
		syn: bundle.syn ? bytesOf(bundle.syn) : null,
		dict: { name, role: dictPart.role },
	};
}

type SettledDict = { files: DictionaryFiles; reader: RangeSource };

/**
 * Opens the stored definitions for reading. A `.dict.dz` with its chunk table
 * stays compressed; a plain gzip is inflated once into a `.dict`.
 */
async function settleDict(stored: Gathered["dict"], ctx: Context): Promise<SettledDict> {
	const { store } = ctx;
	const size = await store.size(stored.name);
	const plain = (name: string, bytes: number): SettledDict => ({
		files: { dict: name, dictzip: false, dictBytes: bytes },
		reader: { size: bytes, read: (offset, length) => store.readRange(name, offset, length) },
	});
	if (stored.role === "dict") return plain(stored.name, size);

	const source = await store.open(stored.name);
	const head = await source.read(0, Math.min(DICTZIP_HEAD_BYTES, size));
	if (!isGzip(head) || size < 18) refuse("DEFINITIONS_DAMAGED");
	const dz = parseDictzip(head, size, await source.read(size - 8, 8));
	if (dz) {
		return {
			files: { dict: stored.name, dictzip: true, dictBytes: size },
			reader: dictzipReader(source, dz),
		};
	}

	const name = `${ctx.id}.dict`;
	const inflated = inflateStream(streamOf(rangeChunks(source, size)), "gzip");
	const bytes = await storeChunks(
		store,
		streamChunks(inflated, new DictionaryError("DEFINITIONS_DAMAGED")),
		name,
		{ maxBytes: DICTIONARY_LIMITS.dictBytes, signal: ctx.signal, checkTime: ctx.checkTime },
	);
	await store.remove(stored.name);
	return plain(name, bytes);
}

function rowsOf(
	entries: ReadonlyArray<{ word: string; offset: number; size: number }>,
): NewDictionaryWord[] {
	return entries.map(({ word, offset, size }) => {
		const key = lookupKey(word);
		// NFKC can stretch one character to many (U+FDFA to 18); the row must stay near the word's size.
		if (utf8.encode(key).byteLength > DICTIONARY_LIMITS.wordBytes) refuse("WORD_UNREADABLE");
		return { key, word: key === word ? null : word, offset, size };
	});
}

/** Lets a frame paint between batches; the parse itself is synchronous. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function writeWords(
	ifo: Ifo,
	gathered: Gathered,
	dict: SettledDict,
	ctx: Context,
): Promise<void> {
	const total = ifo.wordCount + (ifo.synWordCount ?? 0);
	const offsets = new Float64Array(ifo.wordCount);
	const sizes = new Uint32Array(ifo.wordCount);
	let done = 0;
	const step = async (rows: NewDictionaryWord[]) => {
		ctx.checkCancel();
		ctx.checkTime();
		try {
			await addDictionaryWords(ctx.id, rows);
		} catch (err) {
			throw isDiskFull(err) ? new DictionaryError("STORAGE_FULL") : err;
		}
		done += rows.length;
		ctx.onProgress({ phase: "words", fraction: done / Math.max(1, total) });
		await breathe();
	};

	let index = 0;
	const shape = {
		offsetBits: ifo.idxOffsetBits,
		wordCount: ifo.wordCount,
		dictSize: dict.reader.size,
	};
	for (const batch of readIdx(gathered.idx, shape, WORD_BATCH)) {
		for (const entry of batch) {
			offsets[index] = entry.offset;
			sizes[index] = entry.size;
			index++;
		}
		await step(rowsOf(batch));
	}

	if (gathered.syn && ifo.synWordCount !== null) {
		const counts = { synWordCount: ifo.synWordCount, wordCount: ifo.wordCount };
		for (const batch of readSyn(gathered.syn, counts, WORD_BATCH)) {
			await step(
				rowsOf(
					batch.map(({ word, index: at }) => ({
						word,
						offset: offsets[at] ?? 0,
						size: sizes[at] ?? 0,
					})),
				),
			);
		}
	}

	// The first and last definitions prove the file is what the word list describes.
	for (const at of [0, ifo.wordCount - 1]) {
		const size = sizes[at] ?? 0;
		if (ifo.wordCount === 0 || size === 0) continue;
		const bytes = await dict.reader.read(offsets[at] ?? 0, size).catch((err) => {
			throw err instanceof DictionaryError ? err : new DictionaryError("DEFINITIONS_DAMAGED");
		});
		if (bytes.byteLength !== size) refuse("DEFINITIONS_DAMAGED");
	}
}

function classify(files: readonly File[]): { kind: "loose" } | { kind: "archive"; file: File } {
	if (files.some((f) => isUnreadableArchive(f.name))) refuse("UNPACK_FIRST");
	const archives = files.filter((f) => archiveKindOf(f.name));
	if (archives.length === 0) return { kind: "loose" };
	const [archive] = archives;
	if (
		archives.length > 1 ||
		files.some((f) => roleOf(f.name) && !archiveKindOf(f.name)) ||
		!archive
	)
		refuse("MORE_THAN_ONE");
	return { kind: "archive", file: archive };
}

export async function removeStoredFiles(store: OriginalsBackend, id: string): Promise<void> {
	const files = await store.list().catch(() => []);
	await Promise.all(
		files
			.filter((f) => dictionaryIdOfFile(f.name) === id)
			.map((f) => store.remove(f.name).catch(() => undefined)),
	);
}

/**
 * Adds one StarDict dictionary from the picked files: loose parts, or one
 * `.zip`/`.tar.gz`/`.tar` holding them. Everything it wrote is removed again
 * when it is refused, fails or is cancelled; a crash mid-import leaves an
 * `importing` row that start-up removes.
 */
export async function importDictionary(
	files: readonly File[],
	options: DictionaryImportOptions,
): Promise<{ id: string; name: string }> {
	const now = options.now ?? Date.now;
	const startedAt = now();
	const ctx: Context = {
		...options,
		now,
		onProgress: options.onProgress ?? (() => undefined),
		id: crypto.randomUUID(),
		checkCancel: () => {
			if (options.signal?.aborted) throw new DictionaryError("CANCELLED");
		},
		checkTime: () => {
			if (now() - startedAt > MAX_IMPORT_MS) throw new DictionaryError("TIMEOUT");
		},
	};

	const input = classify(files);
	await ensureSpace(neededBytes(files), options.freeBytes);

	let added = false;
	try {
		ctx.checkCancel();
		const gathered =
			input.kind === "loose"
				? await gatherLoose(files, ctx)
				: archiveKindOf(input.file.name) === "zip"
					? await gatherZip(input.file, ctx)
					: await gatherTar(input.file, archiveKindOf(input.file.name) === "tarGz", ctx);
		ctx.checkCancel();

		const ifo = parseIfo(gathered.ifo);
		options.onName?.(ifo.bookName);
		if (gathered.idx.byteLength !== ifo.idxFileSize) refuse("WORDLIST_MISMATCH");
		if (gathered.syn && ifo.synWordCount === null) refuse("WORDLIST_MISMATCH");
		if (await findReadyDictionary(ifo.bookName, ifo.wordCount)) refuse("ALREADY_ADDED");

		const dict = await settleDict(gathered.dict, ctx);
		await ensureSpace(wordRowsBytes(ifo, gathered), options.freeBytes);
		const row = {
			id: ctx.id,
			name: ifo.bookName,
			sourceLang: ifo.lang ?? languageFromName(ifo.bookName),
			wordCount: ifo.wordCount,
			bytes: dict.files.dictBytes + gathered.idx.byteLength + (gathered.syn?.byteLength ?? 0),
			ifoMeta: {
				version: ifo.version,
				sameTypeSequence: ifo.sameTypeSequence,
				author: ifo.author,
				description: ifo.description,
				website: ifo.website,
				date: ifo.date,
			},
			files: dict.files,
			createdAt: now(),
		};
		ctx.checkCancel();
		await addImportingDictionary(row);
		added = true;
		await writeWords(ifo, gathered, dict, ctx);
		ctx.checkCancel();
		await markDictionaryReady(ctx.id);
		return { id: ctx.id, name: row.name };
	} catch (err) {
		if (added) {
			await deleteDictionaryRows(ctx.id).catch(() => undefined);
			void vacuumDb().catch(() => undefined);
		}
		await removeStoredFiles(ctx.store, ctx.id);
		if (options.signal?.aborted) throw new DictionaryError("CANCELLED");
		throw err;
	}
}
