import { describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "@/services/db/schema";

const writes = vi.hoisted(() => ({
	addPageMarks: vi.fn(async () => {}),
	updatePageMark: vi.fn(async () => true),
	setPageMarksDeleted: vi.fn(async () => {}),
	getPageMarksByBook: vi.fn(async () => []),
}));
const scheduleSyncPush = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/queries/page-marks", () => writes);
vi.mock("@/services/sync", () => ({ scheduleSyncPush }));

const { MarkGone } = await import("../marks-io");
const { DB_MARKS } = await import("../db-marks");
const { marksChanged } = await import("@/services/page-marks/marks-changed");

describe("the device's marks", () => {
	it("schedules a push after a mark is drawn, changed or erased, not before or on a failed write", async () => {
		const row = { id: "m1" } as PageMarkRow;
		await DB_MARKS.add([row]);
		await DB_MARKS.update(row);
		await DB_MARKS.setDeleted(["m1"], true, 5);
		expect(writes.setPageMarksDeleted).toHaveBeenCalledWith(["m1"], true, 5);
		expect(scheduleSyncPush).toHaveBeenCalledTimes(3);
		writes.addPageMarks.mockRejectedValueOnce(new Error("disk full"));
		await expect(DB_MARKS.add([row])).rejects.toThrow("disk full");
		await DB_MARKS.load("b");
		expect(scheduleSyncPush).toHaveBeenCalledTimes(3);
	});

	it("lets an open book hear of a sync and of a store left behind, until it closes (LESE-439.3 ac-4)", () => {
		const heard = vi.fn();
		const stop = DB_MARKS.watch?.(heard);
		marksChanged();
		DB_MARKS.tell?.();
		expect(heard).toHaveBeenCalledTimes(2);
		stop?.();
		marksChanged();
		expect(heard).toHaveBeenCalledTimes(2);
	});

	it("says so when the changed mark is gone, and then has nothing to push (LESE-439.3)", async () => {
		scheduleSyncPush.mockClear();
		writes.updatePageMark.mockResolvedValueOnce(false);
		await expect(DB_MARKS.update({ id: "m1" } as PageMarkRow)).rejects.toBeInstanceOf(MarkGone);
		expect(scheduleSyncPush).not.toHaveBeenCalled();
	});
});
