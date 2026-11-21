import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "../../components/toast";
import type { PositionWriteInput } from "../../pages/reader/position-write";
import { readPendingPosition, writePendingPosition } from "../../services/pending-position";
import { reportLoweredRevision, reportMissedPosition } from "../../services/position-revisions";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";
import { RELEASE_GRACE_MS } from "../grace-registry";
import { OWNER_SAVE_MS } from "../position/controller";
import { acquireReaderSession, peekReaderSession, type SessionBook } from "../shell/reader-session";

const io = vi.hoisted(() => ({
	writes: [] as PositionWriteInput[],
	refreshed: vi.fn(),
	syncPush: vi.fn(),
}));

vi.mock("../../pages/reader/position-write", async (importOriginal) => ({
	...(await importOriginal<object>()),
	writeBookPosition: (_qc: unknown, input: PositionWriteInput) => {
		io.writes.push(input);
		return {
			stamp: Math.max(input.readStamp ?? input.baseRev + 1, input.baseRev + 1),
			outcome: Promise.resolve({ kind: "written" }),
		};
	},
	requestSyncPush: io.syncPush,
}));
vi.mock("../../pages/reader/leave-invalidation", () => ({ refreshAfterLeaving: io.refreshed }));
vi.mock("../../components/toast", () => ({ toast: { info: vi.fn(), error: vi.fn() } }));

const text = Array.from({ length: 400 }, (_, i) => `w${i}`).join(" ");
const model = () =>
	modelOf(text, markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }));
const queryClient = new QueryClient();
let n = 0;
let book: SessionBook;

beforeEach(() => {
	vi.useFakeTimers();
	io.writes.length = 0;
	book = {
		id: `b${++n}`,
		seriesId: null,
		wordPosition: 100,
		updatedAt: 5_000,
		lastRead: 5_000,
		contentRev: 1,
	};
});

afterEach(async () => {
	await vi.runAllTimersAsync();
	vi.useRealTimers();
	vi.clearAllMocks();
});

const open = (row = book) =>
	acquireReaderSession(`${row.id}:1`, {
		book: row,
		model,
		loadImage: async () => null,
		queryClient,
	});
const settled = () => vi.advanceTimersByTimeAsync(0);

describe("reader session", () => {
	it("a remount within the grace period keeps the session and ignores its stale seed", async () => {
		const first = open();
		first.session.controller.navigate(250, "jump");
		await settled();
		first.leave();
		const second = open({ ...book, wordPosition: 100 });
		expect(second.session).toBe(first.session);
		expect(second.session.controller.word()).toBe(250);
		expect(io.writes.map((w) => w.word)).toEqual([250]);
		second.leave();
	});

	it("leaving saves the word RSVP held back for its cadence; a reopen after the grace starts from it", async () => {
		const held = open();
		const rsvp = held.session.controller.rsvp();
		rsvp.word(120);
		vi.advanceTimersByTime(OWNER_SAVE_MS / 4);
		rsvp.word(130);
		expect(io.writes.map((w) => w.word)).toEqual([120]);
		held.leave();
		await settled();
		expect(io.writes.map((w) => w.word)).toEqual([120, 130]);
		expect(io.refreshed).toHaveBeenCalledWith(queryClient, book.id, expect.any(Promise), {
			isSaving: true,
		});

		await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
		expect(peekReaderSession(`${book.id}:1`)).toBeUndefined();
		const reopened = open({ ...book, wordPosition: 130, updatedAt: io.writes[1].baseRev + 10 });
		expect(reopened.session.controller.word()).toBe(130);
		reopened.leave();
	});

	it("recovers a newer pending word the last visit could not write, and writes it at its reading time", async () => {
		writePendingPosition(book.id, 180, 9_000, book.contentRev, 7_000);
		const held = open();
		expect(held.session.controller.word()).toBe(180);
		await settled();
		expect(io.writes).toMatchObject([{ word: 180, readAt: 9_000, readStamp: 7_000 }]);
		expect(readPendingPosition(book.id)).toBeNull();
		held.leave();
	});

	it("follows a newer row from another device, and keeps its own word when the reader moved since", async () => {
		const held = open();
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		expect(held.session.controller.word()).toBe(300);
		await settled();
		expect(io.writes).toEqual([]);

		held.session.controller.navigate(320, "jump");
		held.session.considerRow({ wordPosition: 50, updatedAt: 7_000 });
		await settled();
		expect(held.session.controller.word()).toBe(320);
		expect(io.writes.at(-1)).toMatchObject({ word: 320 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(7_000);
		held.leave();
	});

	it("a newer row while browsing moves only the anchor: the view and browse stay", async () => {
		const held = open();
		held.session.controller.jump(350);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		await settled();
		expect(held.session.controller.browseAnchor()?.word).toBe(300);
		expect(held.session.controller.kept().word).toBe(350);
		expect(io.writes.map((w) => w.word)).toEqual([]);
		held.session.controller.back();
		expect(held.session.controller.word()).toBe(300);
		held.leave();
	});

	it("shows no toast for a row that arrives after the reader left", async () => {
		const held = open();
		const { session } = held;
		held.leave();
		await settled();
		session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		expect(session.controller.word()).toBe(300);
		expect(toast.info).not.toHaveBeenCalled();
	});

	it("ignores a row it has seen", () => {
		const held = open();
		held.session.considerRow({ wordPosition: 5, updatedAt: book.updatedAt });
		expect(held.session.controller.word()).toBe(100);
		held.leave();
	});

	it("keeps its own word over a newer row while RSVP is on or the voice speaks", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		await settled();
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		await settled();
		expect(controller.word()).toBe(200);
		expect(io.writes.at(-1)).toMatchObject({ word: 200 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		rsvp.exit();

		const voice = controller.voice(() => {});
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(210);
		await settled();
		held.session.considerRow({ wordPosition: 50, updatedAt: 7_000 });
		await settled();
		expect(controller.word()).toBe(210);
		voice.stop();
		held.leave();
	});

	it("a row a pull skipped for RSVP's own newer save keeps that save", async () => {
		const held = open();
		const rsvp = held.session.controller.rsvp();
		rsvp.jump(200);
		rsvp.exit();
		await settled();
		reportMissedPosition(book.id, { wordPosition: 300, updatedAt: 6_000 });
		await settled();
		expect(held.session.controller.word()).toBe(200);
		held.leave();
	});

	it("follows a lowered revision of its own write: the next write builds on the clamped stamp", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		const stampOf = (w: PositionWriteInput) =>
			Math.max(w.readStamp ?? w.baseRev + 1, w.baseRev + 1);
		const stamp = stampOf(io.writes[0]);
		reportLoweredRevision(book.id, stamp + 1, 5_200);
		reportLoweredRevision("another-book", stamp, 5_300);
		held.session.controller.navigate(260, "jump");
		await settled();
		expect(io.writes[1].baseRev).toBe(stamp);

		reportLoweredRevision(book.id, stampOf(io.writes[1]), 5_500);
		held.session.controller.navigate(270, "jump");
		await settled();
		expect(io.writes[2].baseRev).toBe(5_500);
		held.leave();
	});

	it("after a lowered revision of its own row, a row from another device stamped in between is followed", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		const write = io.writes[0];
		const stamp = Math.max(write.readStamp ?? write.baseRev + 1, write.baseRev + 1);
		held.session.considerRow({ wordPosition: 250, updatedAt: stamp });
		reportLoweredRevision(book.id, stamp, 5_500);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		expect(held.session.controller.word()).toBe(300);
		held.leave();
	});
});
