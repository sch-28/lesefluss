import { describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "@/services/db/schema";
import { DEFAULT_DRAW_STYLE, MAX_MARKS_PER_PAGE } from "../mark-model";
import { createMarksStore, type MarksIO } from "../marks-store";

function memoryIO(rows: PageMarkRow[] = []) {
	const kept = new Map(rows.map((row) => [row.id, row]));
	const io: MarksIO = {
		load: vi.fn(async () => [...kept.values()].filter((row) => !row.deleted)),
		add: vi.fn(async (row: PageMarkRow) => {
			kept.set(row.id, row);
		}),
		setDeleted: vi.fn(async (id: string, deleted: boolean) => {
			const row = kept.get(id);
			if (row) kept.set(id, { ...row, deleted });
		}),
	};
	return { io, live: () => [...kept.values()].filter((row) => !row.deleted).map((row) => row.id) };
}

const stroke = (x: number) => ({ pts: [x, x, x + 10, x + 10] });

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
		]);
		const store = createMarksStore("b", io);
		await store.loaded;
		expect(store.marksOn(2).map((mark) => mark.id)).toEqual(["a"]);
		expect(store.marksOn(5)).toEqual([]);
	});

	it("undoes and redoes the last strokes in order, and keeps what is shown after Done", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		await store.loaded;
		store.add(0, DEFAULT_DRAW_STYLE, stroke(1), 1);
		store.add(0, DEFAULT_DRAW_STYLE, stroke(2), 2);
		store.add(1, DEFAULT_DRAW_STYLE, stroke(3), 3);
		const [first, second] = store.marksOn(0);
		const third = store.marksOn(1)[0];
		store.undo();
		store.undo();
		expect(store.marksOn(0)).toEqual([first]);
		expect(store.marksOn(1)).toEqual([]);
		store.redo();
		expect(store.marksOn(0)).toEqual([first, second]);
		expect(store.canRedo()).toBe(true);
		store.forgetHistory();
		expect(store.canUndo()).toBe(false);
		expect(store.canRedo()).toBe(false);
		await vi.waitFor(() => expect(live()).toEqual([first.id, second.id]));
		expect(third).toBeDefined();
	});

	it("drops the redo once a new stroke is drawn", async () => {
		const { io } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, DEFAULT_DRAW_STYLE, stroke(1), 1);
		store.undo();
		store.add(0, DEFAULT_DRAW_STYLE, stroke(2), 2);
		expect(store.canRedo()).toBe(false);
		expect(store.marksOn(0)).toHaveLength(1);
	});

	it("takes a stroke back off the page when it could not be kept", async () => {
		const { io } = memoryIO();
		io.add = vi.fn(async () => {
			throw new Error("disk full");
		});
		const store = createMarksStore("b", io);
		store.add(0, DEFAULT_DRAW_STYLE, stroke(1), 1);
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
		store.add(0, DEFAULT_DRAW_STYLE, stroke(1), 1);
		store.undo();
		await vi.waitFor(() => expect(store.canRedo()).toBe(false));
	});

	it("shows a stroke again when its undo could not be kept", async () => {
		const { io, live } = memoryIO();
		const store = createMarksStore("b", io);
		store.add(0, DEFAULT_DRAW_STYLE, stroke(1), 1);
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
		for (let i = 0; i < MAX_MARKS_PER_PAGE; i++) store.add(0, DEFAULT_DRAW_STYLE, stroke(1), i);
		expect(store.add(0, DEFAULT_DRAW_STYLE, stroke(1), 9999)).toBe(false);
		expect(store.add(1, DEFAULT_DRAW_STYLE, stroke(1), 9999)).toBe(true);
	});
});
