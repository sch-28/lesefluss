import { describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "@/services/db/schema";
import {
	MAX_MARK_BYTES_PER_BOOK,
	MAX_MARKS_PER_BOOK,
	MAX_MARKS_PER_PAGE,
	type MarkShape,
	markBytes,
} from "../mark-model";
import type { MarksIO } from "../marks-io";
import { createMarksStore } from "../marks-store";

function memoryIO(rows: PageMarkRow[] = []) {
	const kept = new Map(rows.map((row) => [row.id, row]));
	const io: MarksIO = {
		load: vi.fn(async () => [...kept.values()].filter((row) => !row.deleted)),
		add: vi.fn(async (rows: readonly PageMarkRow[]) => {
			for (const row of rows) kept.set(row.id, row);
		}),
		update: vi.fn(async (row: PageMarkRow) => {
			kept.set(row.id, row);
		}),
		setDeleted: vi.fn(async (ids: readonly string[], deleted: boolean) => {
			for (const id of ids) {
				const row = kept.get(id);
				if (row) kept.set(id, { ...row, deleted });
			}
		}),
	};
	return {
		io,
		row: (id: string) => kept.get(id),
		live: () => [...kept.values()].filter((row) => !row.deleted).map((row) => row.id),
	};
}

const stroke = (x: number): MarkShape => ({
	kind: "pen",
	color: "yellow",
	width: "medium",
	geom: { pts: [x, x, x + 10, x + 10] },
	text: null,
});

describe("a book's marks", () => {
	it("loads stored marks by page, skipping a stroke this build cannot draw", async () => {
		const base = {
			bookId: "b",
			kind: "pen",
			color: "blue",
			width: "thin",
			text: null,
			deleted: false,
			updatedAt: 1,
		} as const;
		const { io } = memoryIO([
			{ ...base, id: "a", page: 2, geom: '{"pts":[1,2,3,4]}', createdAt: 1 },
			{ ...base, id: "b", page: 2, geom: '{"pts":[1]}', createdAt: 2 },
			{ ...base, id: "c", page: 5, geom: "nope", createdAt: 3 },
			{ ...base, id: "d", page: 3, color: "teal", geom: '{"pts":[1,2,3,4]}', createdAt: 4 },
		]);
		const store = createMarksStore("b", io);
		await store.loaded;
		expect(store.marksOn(2).map((mark) => mark.id)).toEqual(["a"]);
		expect(store.marksOn(3), "a later release's colour is no reason to skip").toMatchObject([
			{ id: "d", color: "teal" },
		]);
		expect(store.marksOn(5)).toEqual([]);
	});

	it("undoes and redoes the last strokes in order, and keeps what is shown after Done", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		await store.loaded;
		store.add(0, stroke(1), 1);
		store.add(0, stroke(2), 2);
		store.add(1, stroke(3), 3);
		const [first, second] = store.marksOn(0);
		const third = store.marksOn(1)[0];
		store.undo();
		store.undo();
		expect(store.marksOn(0)).toEqual([first]);
		expect(store.marksOn(1)).toEqual([]);
		store.redo();
		const shown = store.marksOn(0);
		expect(shown.map((mark) => mark.geom)).toEqual([first.geom, second.geom]);
		expect(store.canRedo()).toBe(true);
		store.forgetHistory();
		expect(store.canUndo()).toBe(false);
		expect(store.canRedo()).toBe(false);
		await vi.waitFor(() => expect(live()).toEqual([first.id, shown[1].id]));
		expect(third).toBeDefined();
	});

	it("drops the redo once a new stroke is drawn", async () => {
		const { io } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		store.undo();
		store.add(0, stroke(2), 2);
		expect(store.canRedo()).toBe(false);
		expect(store.marksOn(0)).toHaveLength(1);
	});

	it("takes a stroke back off the page when it could not be kept", async () => {
		const { io } = memoryIO();
		io.add = vi.fn(async () => {
			throw new Error("disk full");
		});
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		expect(store.marksOn(0)).toHaveLength(1);
		await vi.waitFor(() => expect(store.marksOn(0)).toEqual([]));
		expect(store.canUndo()).toBe(false);
	});

	it("leaves no redo for a stroke that could not be kept", async () => {
		const { io } = memoryIO();
		io.add = vi.fn(async () => {
			throw new Error("disk full");
		});
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		store.undo();
		await vi.waitFor(() => expect(store.canRedo()).toBe(false));
	});

	it("shows a stroke again when its undo could not be kept", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		io.setDeleted = vi.fn(async () => {
			throw new Error("disk full");
		});
		store.undo();
		expect(store.marksOn(0)).toEqual([]);
		await vi.waitFor(() => expect(store.marksOn(0)).toHaveLength(1));
		expect(store.canRedo()).toBe(false);
		expect(live()).toHaveLength(1);
	});

	it("refuses a stroke on a page that holds as many as it can", async () => {
		const { io } = memoryIO();
		const store = createMarksStore("b", io);
		for (let i = 0; i < MAX_MARKS_PER_PAGE; i++) store.add(0, stroke(1), i);
		expect(store.add(0, stroke(1), 9999)).toBe("page-full");
		expect(store.add(1, stroke(1), 9999)).toBe("done");
	});

	it("refuses a mark past the book's count or weight, keeping every mark it holds", async () => {
		const { io } = memoryIO();
		const refused = vi.fn();
		const store = createMarksStore("b", io, { refused });
		for (let i = 0; i < MAX_MARKS_PER_BOOK; i++) store.add(i, stroke(1), i);
		expect(store.add(MAX_MARKS_PER_BOOK, stroke(1), 1)).toBe("book-full");
		expect(refused).toHaveBeenCalledWith("book-full");
		expect(store.marksOn(0)).toHaveLength(1);
		expect(store.marksOn(MAX_MARKS_PER_BOOK - 1)).toHaveLength(1);

		const heavy = createMarksStore("c", memoryIO().io);
		const pts = Array.from({ length: 4000 }, () => 9999);
		const big: MarkShape = { ...stroke(1), geom: { pts } } as MarkShape;
		let added = 0;
		while (heavy.add(added, big, added) === "done") added++;
		expect(added).toBe(Math.floor(MAX_MARK_BYTES_PER_BOOK / JSON.stringify({ pts }).length));
		expect(heavy.add(added + 1, stroke(1), 1)).toBe("done");
	});

	it("erases marks together, and one undo brings them all back", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		store.add(0, stroke(2), 2);
		store.add(0, stroke(3), 3);
		const [first, second, third] = store.marksOn(0);
		store.remove([first, third]);
		expect(store.marksOn(0)).toEqual([second]);
		await vi.waitFor(() => expect(live()).toEqual([second.id]));
		store.undo();
		expect(store.marksOn(0).map((mark) => mark.geom)).toEqual(
			[first, second, third].map((m) => m.geom),
		);
		await vi.waitFor(() => expect(live()).toHaveLength(3));
		store.redo();
		expect(store.marksOn(0)).toEqual([second]);
	});

	it("brings an erased mark back under a new id, since a synced erase is final", async () => {
		const { io, row, live } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		const [mark] = store.marksOn(0);
		store.remove([mark]);
		store.undo();
		const [back] = store.marksOn(0);
		expect(back).toMatchObject({ geom: mark.geom, createdAt: mark.createdAt });
		expect(back.id).not.toBe(mark.id);
		await vi.waitFor(() => expect(live()).toEqual([back.id]));
		expect(row(mark.id)?.deleted).toBe(true);
		store.redo();
		await vi.waitFor(() => expect(live()).toEqual([]));
		expect(row(back.id)?.deleted).toBe(true);
	});

	it("redoes an undone stroke under a new id, and later undos follow it", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		const [drawn] = store.marksOn(0);
		store.undo();
		store.redo();
		const [back] = store.marksOn(0);
		expect(back.id).not.toBe(drawn.id);
		const moved = { ...stroke(1), geom: { pts: [51, 51, 61, 61] } } as MarkShape;
		store.change(back, moved);
		store.undo();
		expect(store.marksOn(0)).toMatchObject([{ id: back.id, geom: drawn.geom }]);
		store.undo();
		expect(store.marksOn(0)).toEqual([]);
		await vi.waitFor(() => expect(live()).toEqual([]));
	});

	it("stamps a change past the mark's own stamp when this device's clock is behind", () => {
		const { io } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1_000);
		const [mark] = store.marksOn(0);
		store.change(mark, { ...stroke(1), color: "pink" }, 5);
		expect(store.marksOn(0)[0].updatedAt).toBe(1_001);
	});

	it("moves a mark under its id, and undo puts it back", async () => {
		const { io, row } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		const [mark] = store.marksOn(0);
		const moved = { ...stroke(1), geom: { pts: [51, 51, 61, 61] } } as MarkShape;
		expect(store.change(mark, moved, 5)).toBe("done");
		expect(store.marksOn(0)[0]).toMatchObject({ id: mark.id, geom: moved.geom });
		await vi.waitFor(() => expect(row(mark.id)?.geom).toBe(JSON.stringify(moved.geom)));
		store.undo();
		expect(store.marksOn(0)[0]).toMatchObject({ id: mark.id, geom: mark.geom });
		await vi.waitFor(() => expect(row(mark.id)?.geom).toBe(JSON.stringify(mark.geom)));
	});

	it("puts a moved mark back when the move could not be kept", async () => {
		const { io } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, stroke(1), 1);
		const [mark] = store.marksOn(0);
		io.update = vi.fn(async () => {
			throw new Error("disk full");
		});
		store.change(mark, { ...stroke(1), geom: { pts: [51, 51, 61, 61] } } as MarkShape, 5);
		await vi.waitFor(() => expect(store.marksOn(0)[0].geom).toEqual(mark.geom));
		expect(store.canRedo()).toBe(false);
		store.undo();
		expect(store.marksOn(0)).toEqual([]);
	});

	describe("a note", () => {
		const editor = (markId: string | null, text = "") => ({
			page: 0,
			markId,
			geom: { x: 100, y: 200, w: 3500 },
			text,
			style: { color: "blue" as const, width: "medium" as const },
		});

		it("is kept as written when it closes, and an empty one is not kept", async () => {
			const { io } = memoryIO();
			const store = createMarksStore("b", io);
			store.openNote(editor(null));
			store.closeNote();
			expect(store.marksOn(0)).toEqual([]);
			store.openNote(editor(null));
			store.setDraft("<b>bold</b>");
			store.closeNote();
			expect(store.marksOn(0)).toMatchObject([{ kind: "text", text: "<b>bold</b>" }]);
			expect(store.note()).toBeNull();
			expect(store.closeNote()).toBeNull();
		});

		it("is rewritten under its id, and emptied it is erased, each undone in one step", async () => {
			const { io } = memoryIO();
			const store = createMarksStore("b", io);
			store.openNote(editor(null));
			store.setDraft("first");
			store.closeNote();
			const [note] = store.marksOn(0);
			store.openNote(editor(note.id, "first"));
			store.setDraft("second");
			store.closeNote();
			expect(store.marksOn(0)).toMatchObject([{ id: note.id, text: "second" }]);
			store.openNote(editor(note.id, "second"));
			store.setDraft("   ");
			store.closeNote();
			expect(store.marksOn(0)).toEqual([]);
			store.undo();
			const [back] = store.marksOn(0);
			expect(back).toMatchObject({ text: "second" });
			store.undo();
			expect(store.marksOn(0)).toMatchObject([{ id: back.id, text: "first" }]);
		});

		it("keeps only words it can sync, a split character included", () => {
			const store = createMarksStore("b", memoryIO().io);
			store.openNote(editor(null));
			store.setDraft(`a\u0000b${"x".repeat(496)}\ud83d\ude00`);
			store.closeNote();
			expect(store.marksOn(0)[0].text).toBe(`a\ufffdb${"x".repeat(496)}\ufffd`);
		});

		it("keeps the open note when another opens", () => {
			const store = createMarksStore("b", memoryIO().io);
			store.openNote(editor(null));
			store.setDraft("kept");
			store.openNote({ ...editor(null), page: 1 });
			expect(store.marksOn(0)).toMatchObject([{ text: "kept" }]);
			expect(store.note()?.page).toBe(1);
		});

		it("is refused before a word is typed on a full page or book, losing no mark", () => {
			const refused = vi.fn();
			const store = createMarksStore("b", memoryIO().io, { refused });
			for (let i = 0; i < MAX_MARKS_PER_PAGE; i++) store.add(0, stroke(i), i);
			expect(store.openNote(editor(null))).toBe("page-full");
			expect(store.note()).toBeNull();
			expect(store.marksOn(0)).toHaveLength(MAX_MARKS_PER_PAGE);

			const heavy = createMarksStore("c", memoryIO().io, { refused });
			const pts = Array.from({ length: 4000 }, () => 9999);
			const big: MarkShape = { ...stroke(1), geom: { pts } } as MarkShape;
			let added = 0;
			while (heavy.add(added, big, added) === "done") added++;
			while (heavy.add(added, stroke(1), added) === "done") added++;
			expect(heavy.openNote(editor(null))).toBe("book-full");
			expect(refused).toHaveBeenLastCalledWith("book-full");
			expect(heavy.note()).toBeNull();
		});

		it("weighs its words in stored bytes", () => {
			const latin = {
				...stroke(1),
				kind: "text",
				geom: { x: 0, y: 0, w: 1 },
				text: "aaa",
			} as MarkShape;
			const wide = { ...latin, text: "\u6f22\u5b57\u{1F600}" } as MarkShape;
			expect(markBytes(wide) - markBytes(latin)).toBe(3 + 3 + 4 - 3);
		});
	});

	it("loads every kind of mark and leaves out a note without words", async () => {
		const base = {
			bookId: "b",
			color: "pink",
			width: "thick",
			deleted: false,
			updatedAt: 1,
		} as const;
		const { io } = memoryIO([
			{
				...base,
				id: "r",
				kind: "rect",
				page: 0,
				geom: '{"x1":1,"y1":2,"x2":3,"y2":4}',
				text: null,
				createdAt: 1,
			},
			{
				...base,
				id: "t",
				kind: "text",
				page: 0,
				geom: '{"x":1,"y":2,"w":3}',
				text: "hi",
				createdAt: 2,
			},
			{
				...base,
				id: "e",
				kind: "text",
				page: 0,
				geom: '{"x":1,"y":2,"w":3}',
				text: "",
				createdAt: 3,
			},
			{ ...base, id: "a", kind: "arrow", page: 0, geom: '{"pts":[1,2]}', text: null, createdAt: 4 },
		]);
		const store = createMarksStore("b", io);
		await store.loaded;
		expect(store.marksOn(0).map((mark) => mark.id)).toEqual(["r", "t"]);
	});

	it("forgets a picked mark once it is gone", () => {
		const store = createMarksStore("b", memoryIO().io);
		store.add(0, stroke(1), 1);
		const [mark] = store.marksOn(0);
		store.pick(mark);
		expect(store.picked()).toEqual(mark);
		store.undo();
		expect(store.picked()).toBeNull();
	});
});

describe("drawings past the last page (LESE-437)", () => {
	it("are kept but not listed once the book's file is shorter", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		await store.loaded;
		store.add(1, stroke(1), 1);
		store.add(5, stroke(2), 2);
		await vi.waitFor(() => expect(live()).toHaveLength(2));
		expect(store.drawnPages()).toEqual([1, 5]);
		expect(store.drawnPages(5)).toEqual([1]);
		expect(live()).toHaveLength(2);
	});
});
