// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import { memoryStore } from "./memory-store";
import { buildStardict, bytesOf, tar } from "./stardict-fixture";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
}));
vi.mock("../stardict/errors", async (original) => {
	const real = await original<typeof import("../stardict/errors")>();
	return {
		...real,
		DICTIONARY_LIMITS: Object.freeze({
			...real.DICTIONARY_LIMITS,
			ifoBytes: 1000,
			idxBytes: 1000,
			synBytes: 1000,
			archiveInflatedBytes: 8 * 1024 * 1024,
		}),
	};
});
afterAll(close);

const { importDictionary } = await import("../import");
const { DictionaryError } = await import("../stardict/errors");
const { readTar } = await import("../stardict/tar");

let store: ReturnType<typeof memoryStore>;

async function codeOf(promise: Promise<unknown>): Promise<string | null> {
	try {
		await promise;
		return null;
	} catch (err) {
		if (err instanceof DictionaryError) return err.code;
		throw err;
	}
}

const importTar = (bytes: Uint8Array<ArrayBuffer>) =>
	importDictionary([new File([bytes], "dict.tar")], { store, freeBytes: async () => null });

const nothingKept = () => {
	expect(raw.prepare("SELECT COUNT(*) AS n FROM dictionaries").get()).toEqual({ n: 0 });
	expect([...store.files.keys()]).toEqual([]);
};

beforeEach(() => {
	store = memoryStore();
});

describe("archive limits", () => {
	it("refuses an archive that unpacks past its cap", async () => {
		const fixture = buildStardict({ words: [["a", "x"]] });
		const bytes = tar([
			{ name: "a.ifo", bytes: await bytesOf(fixture.ifo) },
			{ name: "a.dict", bytes: new Uint8Array(9 * 1024 * 1024) },
		]);
		expect(await codeOf(importTar(bytes))).toBe("TOO_LARGE");
		nothingKept();
	});

	it("refuses word lists that together pass what it holds in memory", async () => {
		const members = ["a", "b", "c", "d"].map((stem) => ({
			name: `${stem}.idx`,
			bytes: new Uint8Array(900),
		}));
		expect(await codeOf(importTar(tar(members)))).toBe("TOO_LARGE");
		nothingKept();
	});

	it("refuses an archive of more entries than it reads", async () => {
		const entries = Array.from({ length: 10_001 }, (_, i) => ({
			name: `n${i}.txt`,
			bytes: new Uint8Array(0),
		}));
		const read = readTar(new Blob([tar(entries)]).stream(), () => null);
		expect(await codeOf(read)).toBe("ARCHIVE_DAMAGED");
	});
});
