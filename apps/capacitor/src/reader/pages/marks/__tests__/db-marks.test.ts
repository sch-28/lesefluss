import { describe, expect, it, vi } from "vitest";
import type { PageMarkRow } from "@/services/db/schema";

const writes = vi.hoisted(() => ({
	addPageMark: vi.fn(async () => {}),
	updatePageMark: vi.fn(async () => {}),
	setPageMarkDeleted: vi.fn(async () => {}),
	getPageMarksByBook: vi.fn(async () => []),
}));
const scheduleSyncPush = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/queries/page-marks", () => writes);
vi.mock("@/services/sync", () => ({ scheduleSyncPush }));

const { DB_MARKS } = await import("../db-marks");

describe("the device's marks", () => {
	it("schedules a push after a mark is drawn, changed or erased, not before or on a failed write", async () => {
		const row = { id: "m1" } as PageMarkRow;
		await DB_MARKS.add(row);
		await DB_MARKS.update(row);
		await DB_MARKS.setDeleted("m1", true, 5);
		expect(writes.setPageMarkDeleted).toHaveBeenCalledWith("m1", true, 5);
		expect(scheduleSyncPush).toHaveBeenCalledTimes(3);
		writes.addPageMark.mockRejectedValueOnce(new Error("disk full"));
		await expect(DB_MARKS.add(row)).rejects.toThrow("disk full");
		await DB_MARKS.load("b");
		expect(scheduleSyncPush).toHaveBeenCalledTimes(3);
	});
});
