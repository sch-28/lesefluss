// @vitest-environment node
import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";
import { memoryStore } from "./memory-store";
import { buildStardict, filesOf } from "./stardict-fixture";

const { db, raw, close } = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return db;
	},
	writeTransaction: async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
}));
const store = memoryStore();
vi.mock("../store", async (original) => ({
	...(await original<typeof import("../store")>()),
	dictionaryStore: () => store,
}));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("../../originals/stream", () => ({ freeBytes: async () => null }));
afterAll(close);

const { addDictionary, cleanUpDictionaries } = await import("..");
const { addImportingDictionary, getDictionaries } = await import("../../db/queries/dictionaries");

describe("start-up clean-up", () => {
	it("removes an import a crash left and keeps the ready dictionaries", async () => {
		const added = await addDictionary(filesOf(buildStardict({ words: [["a", "x"]] })));
		expect(added.ok).toBe(true);
		const ready = [...store.files.keys()];

		await addImportingDictionary({
			id: "crashed",
			name: "Half",
			sourceLang: null,
			wordCount: 1,
			bytes: 1,
			ifoMeta: {
				version: "2.4.2",
				sameTypeSequence: null,
				author: null,
				description: null,
				website: null,
				date: null,
			},
			files: { dict: "crashed.dict", dictzip: false, dictBytes: 1 },
			createdAt: 0,
		});
		raw
			.prepare(
				"INSERT INTO dictionary_words (dictionary_id, key, word, offset, size) VALUES ('crashed', 'b', NULL, 0, 1)",
			)
			.run();
		store.files.set("crashed.dict", new Uint8Array(1));
		store.files.set("incoming-x.part", new Uint8Array(1));

		await cleanUpDictionaries();
		expect([...store.files.keys()]).toEqual(ready);
		expect((await getDictionaries()).map((d) => d.name)).toEqual(["Test Dictionary"]);
		expect(
			raw
				.prepare("SELECT COUNT(*) AS n FROM dictionary_words WHERE dictionary_id = 'crashed'")
				.get(),
		).toEqual({ n: 0 });
		expect(raw.prepare("SELECT COUNT(*) AS n FROM dictionaries").get()).toEqual({ n: 1 });
	});

	it("reports a refusal with its message", async () => {
		const result = await addDictionary([new File(["x"], "d.7z")]);
		expect(result).toEqual({
			ok: false,
			cancelled: false,
			message: "Unpack the archive first and pick the files inside.",
		});
	});
});
