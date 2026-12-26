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
	vacuumDb: async () => {
		vacuums++;
	},
}));
let vacuums = 0;
const store = memoryStore();
vi.mock("../store", async (original) => ({
	...(await original<typeof import("../store")>()),
	dictionaryStore: () => store,
}));
vi.mock("../../query-client", () => ({ queryClient: { invalidateQueries: vi.fn() } }));
vi.mock("../../originals/stream", () => ({ freeBytes: async () => null }));
afterAll(close);

const { addDictionary, cleanUpDictionaries, removeDictionary } = await import("..");
const { addImportingDictionary, getDictionaries, markDictionaryRemoving } = await import(
	"../../db/queries/dictionaries"
);

const wordCount = (id: string) =>
	raw
		.prepare(
			"SELECT COUNT(*) AS n FROM dictionary_words w JOIN dictionaries d ON d.words_key = w.dictionary_key WHERE d.id = ?",
		)
		.get(id);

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
				"INSERT INTO dictionary_words (dictionary_key, key, word, offset, size) SELECT words_key, 'b', NULL, 0, 1 FROM dictionaries WHERE id = 'crashed'",
			)
			.run();
		store.files.set("crashed.dict", new Uint8Array(1));
		store.files.set("incoming-x.part", new Uint8Array(1));

		await cleanUpDictionaries();
		expect([...store.files.keys()]).toEqual(ready);
		expect((await getDictionaries()).map((d) => d.name)).toEqual(["Test Dictionary"]);
		expect(raw.prepare("SELECT COUNT(*) AS n FROM dictionary_words").get()).toEqual({ n: 1 });
		expect(raw.prepare("SELECT COUNT(*) AS n FROM dictionaries").get()).toEqual({ n: 1 });
	});

	it("finishes a removal a crash broke off (LESE-142.3)", async () => {
		const added = await addDictionary(
			filesOf(buildStardict({ name: "Crash", words: [["c", "z"]] })),
		);
		if (!added.ok) throw new Error("not added");
		const [row] = (await getDictionaries()).filter((d) => d.name === added.name).slice(-1);
		if (!row) throw new Error("no row");
		await markDictionaryRemoving(row.id);

		await cleanUpDictionaries();
		expect((await getDictionaries()).some((d) => d.id === row.id)).toBe(false);
		expect(wordCount(row.id)).toEqual({ n: 0 });
		expect([...store.files.keys()].some((k) => k.startsWith(row.id))).toBe(false);
	});

	it("shows Cancelling once Cancel is pressed, then ends cancelled (LESE-412.5)", async () => {
		const { dictionaryImport } = await import("../import-state");
		const pending = addDictionary(filesOf(buildStardict({ name: "Stop", words: [["s", "v"]] })));
		const running = dictionaryImport.get();
		if (running.status !== "running") throw new Error("not running");
		expect(running.cancelling).toBe(false);
		running.cancel();
		expect(dictionaryImport.get()).toMatchObject({ status: "running", cancelling: true });
		expect(await pending).toEqual({ ok: false, cancelled: true });
		expect(dictionaryImport.get().status).toBe("idle");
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

describe("removeDictionary (LESE-142.3)", () => {
	it("deletes the row, its words and its files, and keeps the other dictionaries", async () => {
		await addDictionary(filesOf(buildStardict({ name: "Keep", words: [["k", "v"]] })));
		await addDictionary(filesOf(buildStardict({ name: "Gone", words: [["g", "v"]] })));
		const rows = await getDictionaries();
		const gone = rows.find((d) => d.name === "Gone");
		const keep = rows.find((d) => d.name === "Keep");
		if (!gone || !keep) throw new Error("not added");
		expect([...store.files.keys()].some((k) => k.startsWith(gone.id))).toBe(true);

		vacuums = 0;
		await removeDictionary(gone.id);
		await vi.waitFor(() => expect(vacuums).toBe(1));
		expect((await getDictionaries()).map((d) => d.id)).not.toContain(gone.id);
		expect(wordCount(gone.id)).toEqual({ n: 0 });
		expect([...store.files.keys()].some((k) => k.startsWith(gone.id))).toBe(false);
		expect(wordCount(keep.id)).not.toEqual({ n: 0 });
		expect([...store.files.keys()].some((k) => k.startsWith(keep.id))).toBe(true);
	});
});
