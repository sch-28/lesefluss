import { describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "@/services/db/schema";
import { MAX_MARKS_PER_PAGE, type MarkShape } from "../mark-model";
import type { MarkNotices } from "../mark-notices";
import { MarkGone, type MarksIO } from "../marks-io";
import { createMarksStore } from "../marks-store";

const stroke = (x: number): MarkShape => ({
	kind: "pen",
	color: "blue",
	width: "medium",
	geom: { pts: [x, x, x + 10, x + 10] },
	text: null,
});
const row = (id: string, over: Partial<PageMarkRow> = {}): PageMarkRow => ({
	...stroke(1),
	id,
	bookId: "b",
	page: 0,
	geom: '{"pts":[1,1,11,11]}',
	deleted: false,
	createdAt: 1,
	updatedAt: 1,
	...over,
});
const NOTE = {
	page: 0,
	markId: null,
	geom: { x: 1000, y: 1000, w: 3500 },
	text: "",
	style: { color: "blue", width: "medium" },
} as const;

/** The marks table, whose next reads or writes can be made to fail, and another device writing to it. */
function table(rows: PageMarkRow[] = []) {
	const kept = new Map(rows.map((r) => [r.id, r]));
	const fails = { load: 0, write: 0 };
	let listener: (() => void) | null = null;
	const held = { load: Promise.resolve(), write: Promise.resolve() };
	/** The next reads or writes come through only when the answer is called. */
	const hold = (what: "load" | "write") => {
		let release = () => {};
		held[what] = new Promise((resolve) => {
			release = resolve;
		});
		return release;
	};
	const attempt = (what: "load" | "write") => {
		if (fails[what] === 0) return;
		fails[what]--;
		throw new Error("disk full");
	};
	const io: MarksIO = {
		load: vi.fn(async () => {
			attempt("load");
			const read = [...kept.values()].filter((r) => !r.deleted);
			await held.load;
			return read;
		}),
		add: async (rows) => {
			await held.write;
			attempt("write");
			for (const r of rows) kept.set(r.id, r);
		},
		update: async (r) => {
			attempt("write");
			if (kept.get(r.id)?.deleted !== false) throw new MarkGone();
			kept.set(r.id, r);
		},
		setDeleted: async (ids, deleted) => {
			attempt("write");
			for (const id of ids) {
				const r = kept.get(id);
				if (r) kept.set(id, { ...r, deleted });
			}
		},
		watch: (next) => {
			listener = next;
			return () => {
				listener = null;
			};
		},
		tell: vi.fn(),
	};
	return {
		io,
		fails,
		hold,
		live: () => [...kept.values()].filter((r) => !r.deleted),
		get: (id: string) => kept.get(id),
		isWatched: () => listener !== null,
		/** A sync wrote these. */
		pull(...pulled: PageMarkRow[]) {
			for (const r of pulled) kept.set(r.id, r);
			listener?.();
		},
	};
}

const notices = () => ({
	refused: vi.fn<MarkNotices["refused"]>(),
	unsaved: vi.fn<MarkNotices["unsaved"]>(),
	gone: vi.fn<MarkNotices["gone"]>(),
	unread: vi.fn<MarkNotices["unread"]>(),
	unreadOver: vi.fn<MarkNotices["unreadOver"]>(),
});
const settled = () => new Promise((resolve) => setTimeout(resolve));

async function open(rows: PageMarkRow[] = []) {
	const db = table(rows);
	const told = notices();
	const store = createMarksStore("b", db.io, told);
	const leave = store.attach();
	await store.loaded;
	const ids = (page = 0) => store.marksOn(page).map((mark) => mark.id);
	return { db, told, store, leave, ids };
}

describe("a change that was not saved (LESE-439.3 ac-1)", () => {
	it("leaves the page, is told, and Try again saves it", async () => {
		const { db, told, store, ids } = await open();
		db.fails.write = 1;
		store.add(0, stroke(5));
		await settled();
		expect([ids(), store.canUndo()]).toEqual([[], false]);
		expect(told.unsaved).toHaveBeenCalledExactlyOnceWith("drawing", expect.any(Function));
		told.unsaved.mock.calls[0][1]?.();
		await settled();
		expect(db.live()).toHaveLength(1);
		expect(ids()).toEqual([db.live()[0].id]);
	});

	it("puts an edit, a deletion and an undo back as they are stored", async () => {
		const { db, told, store, ids } = await open([row("a")]);
		const [mark] = store.marksOn(0);
		db.fails.write = 1;
		store.change(mark, { ...mark, color: "red" });
		await settled();
		expect(store.marksOn(0)[0].color).toBe("blue");
		db.fails.write = 1;
		store.remove([mark]);
		await settled();
		expect(ids()).toEqual(["a"]);
		store.remove(store.marksOn(0));
		await settled();
		db.fails.write = 1;
		store.undo();
		await settled();
		expect(ids()).toEqual([]);
		expect(told.unsaved.mock.calls.map(([what, again]) => [what, !!again])).toEqual([
			["drawing", true],
			["deletion", true],
			["step", false],
		]);
	});

	it("an undone deletion that is not stored leaves no older step of the drawing behind", async () => {
		const { db, told, store, ids } = await open();
		store.add(0, stroke(5));
		await settled();
		const [mark] = store.marksOn(0);
		store.change(mark, { ...mark, color: "red" });
		await settled();
		store.remove(store.marksOn(0));
		await settled();
		db.fails.write = 1;
		store.undo();
		await settled();
		expect([ids(), store.canUndo(), store.canRedo()]).toEqual([[], false, false]);
		expect(told.gone).not.toHaveBeenCalled();
	});

	it("shows what is stored when only the second of two quick edits was", async () => {
		const { db, store } = await open([row("a")]);
		db.fails.write = 1;
		const [mark] = store.marksOn(0);
		store.change(mark, { ...mark, color: "red" });
		const [red] = store.marksOn(0);
		store.change(red, { ...red, width: "thick" });
		await settled();
		await settled();
		const kept = db.get("a");
		const [shown] = store.marksOn(0);
		expect([shown.color, shown.width]).toEqual([kept?.color, kept?.width]);
	});

	it("keeps a note's words for the retry", async () => {
		const { db, told, store } = await open();
		db.fails.write = 1;
		store.openNote(NOTE);
		store.setDraft("Remember this");
		store.closeNote();
		await settled();
		expect(told.unsaved).toHaveBeenCalledWith("note", expect.any(Function));
		told.unsaved.mock.calls[0][1]?.();
		await settled();
		expect(db.live().map((r) => r.text)).toEqual(["Remember this"]);
	});
});

describe("marks that could not be read (LESE-439.3 ac-2)", () => {
	it("are told and read on Try again, and what was drawn meanwhile overwrites nothing", async () => {
		const db = table([row("stored")]);
		db.fails.load = 1;
		const told = notices();
		const store = createMarksStore("b", db.io, told);
		expect(await store.loaded).toBe(false);
		expect(store.hasFailedToLoad()).toBe(true);
		store.add(0, stroke(7));
		await settled();
		expect(db.live()).toHaveLength(2);
		told.unread.mock.calls[0][0]();
		await settled();
		expect(store.hasFailedToLoad()).toBe(false);
		expect(store.marksOn(0)).toHaveLength(2);
		expect(db.get("stored")).toEqual(row("stored"));
		expect(told.unreadOver).toHaveBeenCalled();
	});
});

describe("a mark changed while it is still being written (LESE-439.3)", () => {
	it("is written after it, not taken for one deleted elsewhere", async () => {
		const { db, told, store } = await open();
		const release = db.hold("write");
		store.add(0, stroke(5));
		const [mark] = store.marksOn(0);
		store.change(mark, { ...mark, color: "red" });
		release();
		await settled();
		expect(db.live()).toMatchObject([{ color: "red" }]);
		expect(told.gone).not.toHaveBeenCalled();
	});

	it("comes back once, as changed, when it could not be written", async () => {
		const { db, told, store, ids } = await open();
		const release = db.hold("write");
		db.fails.write = 1;
		store.add(0, stroke(5));
		const [mark] = store.marksOn(0);
		store.change(mark, { ...mark, color: "red" });
		release();
		await settled();
		expect([ids(), told.gone.mock.calls]).toEqual([[], []]);
		expect(told.unsaved).toHaveBeenCalledTimes(1);
		told.unsaved.mock.calls[0][1]?.();
		await settled();
		expect(db.live()).toMatchObject([{ color: "red" }]);
	});
});

describe("leaving with a note open (LESE-439.3 ac-3)", () => {
	it("writes it, tells a store opened meanwhile, and stops listening", async () => {
		const { db, store, leave } = await open();
		store.openNote(NOTE);
		store.setDraft("Half a thought");
		leave();
		await settled();
		expect(db.live().map((r) => r.text)).toEqual(["Half a thought"]);
		expect(db.io.tell).toHaveBeenCalled();
		expect(db.isWatched()).toBe(false);
	});
});

describe("marks another device changed (LESE-439.3 ac-4)", () => {
	const red = row("a", { color: "red", updatedAt: 9 });

	it("come in at once, added, changed and deleted", async () => {
		const { db, store, ids } = await open([row("a"), row("b", { createdAt: 2 })]);
		db.pull(red, row("b", { deleted: true }), row("c", { page: 4 }));
		await settled();
		expect([ids(0), ids(4)]).toEqual([["a"], ["c"]]);
		expect(store.marksOn(0)[0].color).toBe("red");
	});

	it("come in with the next own change when reading them failed", async () => {
		const { db, store } = await open([row("a")]);
		db.fails.load = 1;
		db.pull(red);
		await settled();
		expect(store.marksOn(0)[0].color).toBe("blue");
		store.add(1, stroke(5));
		await settled();
		await settled();
		expect(store.marksOn(0)[0].color).toBe("red");
	});

	it("wait for the stroke or note in progress, which stays as it is", async () => {
		const { db, store, ids } = await open([row("a")]);
		const live = { page: 0, shape: stroke(3) } as unknown as Parameters<typeof store.setLive>[0];
		store.setLive(live);
		db.pull(row("c", { createdAt: 2 }));
		await settled();
		expect(ids()).toEqual(["a"]);
		store.setLive(null);
		await settled();
		expect(ids()).toEqual(["a", "c"]);

		store.openNote(NOTE);
		store.setDraft("Typing");
		db.pull(row("d", { createdAt: 3 }));
		await settled();
		expect([ids(), !!store.note()]).toEqual([["a", "c"], true]);
		store.closeNote();
		await settled();
		expect(ids()).toHaveLength(4);
		expect(ids()).toContain("d");
	});

	it("never take away what was drawn or is typed while they are read", async () => {
		const { db, store, ids } = await open([row("a")]);
		let release = db.hold("load");
		db.pull(row("c", { createdAt: 2 }));
		store.add(0, stroke(5));
		const own = ids()[1];
		release();
		await settled();
		expect([ids().includes(own), ids().includes("c"), store.canUndo()]).toEqual([true, true, true]);

		release = db.hold("load");
		db.pull(row("a", { deleted: true }));
		store.openNote({ ...NOTE, markId: "a" });
		release();
		await settled();
		expect([ids().includes("a"), !!store.note()]).toEqual([true, true]);
		store.closeNote();
		await settled();
		expect(ids()).not.toContain("a");
	});

	it("bring back no mark undone while the first read was under way", async () => {
		const db = table([row("stored")]);
		db.fails.load = 1;
		const store = createMarksStore("b", db.io);
		await store.loaded;
		store.add(0, stroke(7));
		await settled();
		const release = db.hold("load");
		const read = store.load();
		store.undo();
		release();
		await read;
		await settled();
		expect(store.marksOn(0).map((mark) => mark.id)).toEqual(["stored"]);
	});

	it("keep the undo steps of marks no other device touched", async () => {
		const { db, store, ids } = await open([row("a")]);
		store.add(0, stroke(5));
		const own = ids()[1];
		const [mark] = store.marksOn(0);
		store.change(mark, { ...mark, color: "pink" });
		await settled();
		db.pull({ ...red, updatedAt: Date.now() + 1000 });
		await settled();
		store.undo();
		await settled();
		expect(ids(), "the older look of a changed mark is no step any more").toEqual(["a"]);
		expect(store.marksOn(0)[0].color).toBe("red");
		expect(db.get(own)?.deleted).toBe(true);
	});
});

describe("an edit of a mark deleted elsewhere (LESE-439.3 ac-5)", () => {
	it("is told, the mark leaves the page, and Add it back keeps the edited one", async () => {
		const { db, told, store, ids } = await open([row("a")]);
		const [mark] = store.marksOn(0);
		await db.io.setDeleted(["a"], true, 2);
		store.change(mark, { ...mark, color: "red" });
		await settled();
		expect([ids(), store.canUndo()]).toEqual([[], false]);
		expect(told.gone).toHaveBeenCalledExactlyOnceWith("drawing", expect.any(Function));
		expect(told.unsaved).not.toHaveBeenCalled();
		told.gone.mock.calls[0][1]();
		told.gone.mock.calls[0][1]();
		await settled();
		expect(db.live(), "two taps add it back once").toHaveLength(1);
		expect(db.live()).toMatchObject([{ color: "red" }]);
		expect(db.get("a")?.deleted).toBe(true);
	});
});

describe("deleting a page's marks from the list (LESE-439.4 ac-1)", () => {
	it("undoes after a sync and after the book was left, under new ids", async () => {
		const { db, store, leave } = await open([row("a"), row("b", { createdAt: 2 })]);
		const cleared = store.clearPage(0);
		expect(await cleared?.isDeleted).toBe(true);
		expect(db.live()).toEqual([]);
		db.pull(row("a", { deleted: true }), row("c", { page: 3 }));
		await settled();
		leave();
		await cleared?.undo();
		await settled();
		const back = db.live().filter((r) => r.page === 0);
		expect(back.map((r) => r.geom)).toEqual([row("a").geom, row("b").geom]);
		expect(back.map((r) => r.id)).not.toContain("a");
		expect(db.get("a")?.deleted).toBe(true);
	});

	it("is no undo step, keeps steps on other pages, and says when there is no room to undo", async () => {
		const { told, store, ids } = await open([row("a")]);
		store.add(1, stroke(2));
		const cleared = store.clearPage(0);
		await cleared?.isDeleted;
		store.undo();
		expect([ids(0), ids(1)]).toEqual([[], []]);
		for (let i = 0; i < MAX_MARKS_PER_PAGE; i++) store.add(0, stroke(i));
		await cleared?.undo();
		expect(told.refused).toHaveBeenLastCalledWith("page-full");
		expect(ids(0)).toHaveLength(MAX_MARKS_PER_PAGE);
	});

	it("brings each drawing back once, for two taps on Undo and after an Undo that failed", async () => {
		const { db, told, store, ids } = await open([row("a"), row("b", { createdAt: 2 })]);
		const cleared = store.clearPage(0);
		await cleared?.isDeleted;
		db.fails.write = 1;
		await Promise.all([cleared?.undo(), cleared?.undo()]);
		await settled();
		expect([ids(), db.live()]).toEqual([[], []]);
		expect(told.unsaved).toHaveBeenCalledExactlyOnceWith("page-undo", expect.any(Function));
		told.unsaved.mock.calls[0][1]?.();
		await settled();
		expect(ids()).toHaveLength(2);
		expect(db.live()).toHaveLength(2);
	});

	it("keeps the whole page and says so when the delete was not written", async () => {
		const { db, told, store, ids } = await open([row("a"), row("b", { createdAt: 2 })]);
		db.fails.write = 1;
		const cleared = store.clearPage(0);
		expect(await cleared?.isDeleted).toBe(false);
		await cleared?.undo();
		await settled();
		expect(ids()).toEqual(["a", "b"]);
		expect(told.unsaved).toHaveBeenCalledExactlyOnceWith("page-deletion", null);
	});

	it("answers nothing for a page without marks", async () => {
		expect((await open()).store.clearPage(0)).toBeNull();
	});
});
