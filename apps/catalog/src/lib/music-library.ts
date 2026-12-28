import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const HASH = /^[0-9a-f]{64}$/;
const PIECE_FILE = /^([0-9a-f]{64})\.mp3$/;

export type MusicFile = { path: string; bytes: number };

export type MusicLibrary = {
	/** By content hash: only what was checked at startup is ever served. */
	files: ReadonlyMap<string, MusicFile>;
	withdrawnIds: string[];
};

type Withdrawn = { id: string; files: string[] };

function isWithdrawn(value: unknown): value is Withdrawn {
	const entry = value as Partial<Withdrawn> | null;
	return (
		typeof entry?.id === "string" &&
		Array.isArray(entry.files) &&
		entry.files.every((file) => typeof file === "string" && HASH.test(file))
	);
}

function isMissing(err: unknown): boolean {
	return (err as NodeJS.ErrnoException).code === "ENOENT";
}

async function readWithdrawn(dir: string): Promise<Withdrawn[]> {
	let text: string;
	try {
		text = await readFile(join(dir, "withdrawn.json"), "utf8");
	} catch (err) {
		if (isMissing(err)) return [];
		throw err;
	}
	const list: unknown = JSON.parse(text);
	if (!Array.isArray(list) || !list.every(isWithdrawn)) {
		throw new Error("withdrawn.json is not a list of { id, files: [sha256] }");
	}
	return list;
}

async function hashOf(path: string): Promise<string> {
	const hash = createHash("sha256");
	await pipeline(createReadStream(path), hash);
	return hash.digest("hex");
}

/** Serves nothing rather than a piece that may be withdrawn when the directory cannot be read. */
export async function loadMusicLibrary(
	dir: string,
	logError: (message: string, err?: unknown) => void = console.error,
): Promise<MusicLibrary> {
	try {
		const withdrawn = await readWithdrawn(dir);
		const withdrawnFiles = new Set(withdrawn.flatMap(({ files }) => files));
		const files = new Map<string, MusicFile>();
		for (const name of (await readdir(dir)).sort()) {
			if (!name.endsWith(".mp3")) continue;
			const path = join(dir, name);
			const expected = PIECE_FILE.exec(name)?.[1];
			if (!expected || (await hashOf(path)) !== expected) {
				logError(`[music] ${name} does not match its hash, not served`);
				continue;
			}
			if (!withdrawnFiles.has(expected)) {
				files.set(expected, { path, bytes: (await stat(path)).size });
			}
		}
		return { files, withdrawnIds: withdrawn.map(({ id }) => id) };
	} catch (err) {
		if (!isMissing(err)) logError("[music] directory not readable, no piece served", err);
		return { files: new Map(), withdrawnIds: [] };
	}
}
