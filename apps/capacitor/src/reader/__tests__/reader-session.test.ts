import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "../../components/toast";
import type { PositionWriteInput, PositionWriteOutcome } from "../../pages/reader/position-write";
import { readPendingPosition, writePendingPosition } from "../../services/pending-position";
import {
	recordOwnRevision,
	reportLoweredRevision,
	reportMissedPosition,
} from "../../services/position-revisions";
import {
	_resetPositionCountsForTests,
	flushPositionCounts,
	POSITION_COUNTS_EVENT,
} from "../../services/telemetry/position-counts";
import { block, markupOf, modelOf } from "../dom/__tests__/fixture";
import { RELEASE_GRACE_MS } from "../grace-registry";
import { fakeView } from "../position/__tests__/fakes";
import { OWNER_SAVE_MS } from "../position/controller";
import { TAIL_MS } from "../position/settle-tail";
import { acquireReaderSession, peekReaderSession, type SessionBook } from "../shell/reader-session";

const io = vi.hoisted(() => ({
	writes: [] as PositionWriteInput[],
	refreshed: vi.fn(),
	syncPush: vi.fn(),
	pauses: new Set<() => void>(),
	held: null as Promise<PositionWriteOutcome> | null,
	reported: [] as { type: string; extra?: Record<string, unknown> }[],
	reportThrows: false,
}));

vi.mock("../../services/telemetry/index", async (importOriginal) => ({
	...(await importOriginal<object>()),
	isTelemetryEnabled: () => true,
	reportEvent: (type: string, { extra }: { extra?: Record<string, unknown> } = {}) => {
		if (io.reportThrows) throw new Error("reporter broke");
		io.reported.push({ type, extra });
		return true;
	},
}));

vi.mock("../../pages/reader/position-write", async (importOriginal) => ({
	...(await importOriginal<object>()),
	writeBookPosition: (_qc: unknown, input: PositionWriteInput) => {
		io.writes.push(input);
		return {
			stamp: Math.max(input.readStamp ?? input.baseRev + 1, input.baseRev + 1),
			outcome: io.held ?? Promise.resolve({ kind: "written" }),
		};
	},
	requestSyncPush: io.syncPush,
}));
vi.mock("../../pages/reader/leave-invalidation", () => ({ refreshAfterLeaving: io.refreshed }));
vi.mock("../../components/toast", () => ({
	toast: { info: vi.fn(), error: vi.fn(), dismiss: vi.fn() },
}));
vi.mock("@capacitor/app", () => ({
	App: {
		addListener: (_event: "pause", listener: () => void) => {
			io.pauses.add(listener);
			return Promise.resolve({ remove: () => io.pauses.delete(listener) });
		},
	},
}));

const text = Array.from({ length: 400 }, (_, i) => `w${i}`).join(" ");
const model = () =>
	modelOf(text, markupOf({ blocks: [block("paragraph", { start: 0, end: text.length })] }));
const queryClient = new QueryClient();
let n = 0;
let book: SessionBook;

beforeEach(() => {
	vi.useFakeTimers();
	io.writes.length = 0;
	io.held = null;
	io.reported.length = 0;
	io.reportThrows = false;
	_resetPositionCountsForTests();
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
/** Flushes the position counts and returns the scroll layout's counts of that batch. */
const countsSent = () => {
	const before = io.reported.length;
	flushPositionCounts();
	const batch = io.reported.slice(before).find((event) => event.type === POSITION_COUNTS_EVENT);
	return batch?.extra?.scroll;
};
const written = () => io.writes.map((w) => w.word);
const toastAction = (call = -1) => {
	const options = vi.mocked(toast.info).mock.calls.at(call)?.[1] as {
		action?: { onClick: () => void };
	};
	options?.action?.onClick();
};
const hide = () => {
	Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
	document.dispatchEvent(new Event("visibilitychange"));
	Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
};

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

	it("L11d: two commits, a leave and a reopen within the grace period while the second write is in flight seed the second word; the DB ends at the second", async () => {
		const first = open();
		first.session.controller.navigate(200, "jump");
		await settled();
		let land!: () => void;
		io.held = new Promise((resolve) => {
			land = () => resolve({ kind: "written" });
		});
		first.session.controller.navigate(250, "jump");
		first.leave();
		const reopened = open({ ...book, wordPosition: 200, updatedAt: io.writes[0].baseRev + 1 });
		expect(reopened.session.controller.word()).toBe(250);
		land();
		await settled();
		reopened.leave();
		await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
		expect(written()).toEqual([200, 250]);
	});

	it("L11h: a save queued behind a stalled write is handed to the pending entry at once; a fresh process recovers it", async () => {
		const held = open();
		io.held = new Promise(() => {});
		held.session.controller.navigate(200, "jump");
		held.session.controller.navigate(250, "jump");
		await settled();
		expect(written(), "the queued save is not written yet").toEqual([200]);
		expect(readPendingPosition(book.id)).toMatchObject({ word: 250 });
		const afterKill = acquireReaderSession(`${book.id}:after-kill`, {
			book,
			model,
			loadImage: async () => null,
			queryClient,
		});
		expect(afterKill.session.controller.word()).toBe(250);
		afterKill.leave();
		held.leave();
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

	it("L13: recovers a newer pending word the last visit could not write, shows it, and writes it at its reading time", async () => {
		writePendingPosition(book.id, 180, 9_000, book.contentRev, 7_000);
		const held = open();
		expect(held.session.controller.word()).toBe(180);
		expect(held.session.controller.kept().word).toBe(180);
		await settled();
		expect(io.writes).toMatchObject([{ word: 180, readAt: 9_000, readStamp: 7_000 }]);
		expect(readPendingPosition(book.id)).toBeNull();
		held.leave();
	});

	it("L11c: recovers an abandoned word after a lastRead-only write, never one older than the stored position", async () => {
		writePendingPosition(book.id, 180, 4_000, book.contentRev, 6_000);
		const held = open({ ...book, lastRead: 9_000 });
		expect(held.session.controller.word()).toBe(180);
		held.leave();
		await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);

		const stored = { ...book, id: `${book.id}-stored`, updatedAt: 6_000 };
		writePendingPosition(stored.id, 180, 9_500, book.contentRev, 6_000);
		const behind = open(stored);
		expect(behind.session.controller.word()).toBe(100);
		behind.leave();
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

	it("L5c: a newer row this device wrote outside the session moves a reader that has not moved, silently; its next save builds on it", async () => {
		const held = open();
		void recordOwnRevision(book.id, 6_000);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		expect(held.session.controller.word(), "the cached seed gives way to the fresh row").toBe(300);
		expect(toast.info).not.toHaveBeenCalled();
		await settled();
		expect(io.writes).toEqual([]);
		held.session.controller.navigate(320, "jump");
		await settled();
		expect(io.writes.at(-1)).toMatchObject({ word: 320 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		held.leave();
	});

	const stampOf = (write: PositionWriteInput) =>
		Math.max(write.readStamp ?? write.baseRev + 1, write.baseRev + 1);

	it("L5c: a chapter picked in book detail right after leaving opens the reopened session there", async () => {
		const first = open();
		first.session.controller.navigate(250, "jump");
		await settled();
		first.leave();
		await settled();
		const picked = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, picked);
		const second = open({ ...book, wordPosition: 40, updatedAt: picked });
		expect(second.session).toBe(first.session);
		second.session.considerRow({ wordPosition: 40, updatedAt: picked });
		expect(second.session.controller.word()).toBe(40);
		expect(toast.info).not.toHaveBeenCalled();
		second.leave();
	});

	it("L5c: a pick written before a stale-seeded session opened wins over the session's first save, which comes back stale (LESE-261)", async () => {
		const held = open();
		void recordOwnRevision(book.id, 6_000);
		io.held = Promise.resolve({ kind: "stale", row: { wordPosition: 40, updatedAt: 6_000 } });
		held.session.controller.navigate(250, "jump");
		await settled();
		expect(held.session.controller.word(), "the reader moves to the pick").toBe(40);
		io.held = null;
		held.session.considerRow({ wordPosition: 40, updatedAt: 6_000 });
		await settled();
		expect(written(), "no save undoes the pick").toEqual([250]);
		held.session.controller.navigate(60, "jump");
		await settled();
		expect(io.writes.at(-1)).toMatchObject({ word: 60 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		held.leave();
	});

	it("L5c: a pick written before a stale-seeded session opened, seen while its first save is in flight, wins over it (LESE-261)", async () => {
		const held = open();
		let land!: (outcome: PositionWriteOutcome) => void;
		io.held = new Promise((resolve) => {
			land = resolve;
		});
		held.session.controller.navigate(250, "jump");
		await settled();
		void recordOwnRevision(book.id, 6_000);
		held.session.considerRow({ wordPosition: 40, updatedAt: 6_000 });
		expect(held.session.controller.word()).toBe(40);
		land({ kind: "stale", row: { wordPosition: 40, updatedAt: 6_000 } });
		await settled();
		expect(held.session.controller.word()).toBe(40);
		expect(written(), "no save undoes the pick").toEqual([250]);
		held.leave();
	});

	it("L5c: a chapter pick that lands while the session's last save is in flight wins over it", async () => {
		const held = open();
		io.held = new Promise(() => {});
		held.session.controller.navigate(250, "jump");
		held.leave();
		await settled();
		const picked = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, picked);
		held.session.considerRow({ wordPosition: 40, updatedAt: picked });
		await settled();
		expect(held.session.controller.word()).toBe(40);
		expect(written()).toEqual([250]);
	});

	it("L5c: a chapter pick after leaving wins over a save queued behind a stalled write; the stale write lands nothing, a reopen opens at the pick", async () => {
		const held = open();
		let land!: (outcome: PositionWriteOutcome) => void;
		io.held = new Promise((resolve) => {
			land = resolve;
		});
		held.session.controller.navigate(250, "jump");
		held.session.controller.navigate(260, "jump");
		held.leave();
		await settled();
		const picked = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, picked);
		held.session.considerRow({ wordPosition: 40, updatedAt: picked });
		expect(held.session.controller.word()).toBe(40);
		land({ kind: "stale", row: { wordPosition: 40, updatedAt: picked } });
		await settled();
		expect(written(), "the queued 260 is dropped").toEqual([250]);
		await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
		const reopened = open({ ...book, wordPosition: 40, updatedAt: picked });
		expect(reopened.session.controller.word()).toBe(40);
		reopened.leave();
	});

	it("L5c: a pick adopted while a save waits behind a stalled write replaces it, even when the stalled write then lands", async () => {
		const held = open();
		let land!: (outcome: PositionWriteOutcome) => void;
		io.held = new Promise((resolve) => {
			land = resolve;
		});
		held.session.controller.navigate(250, "jump");
		held.session.controller.navigate(260, "jump");
		held.leave();
		await settled();
		const picked = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, picked);
		held.session.considerRow({ wordPosition: 40, updatedAt: picked });
		land({ kind: "written" });
		await settled();
		expect(written(), "the queued 260 is not written over the pick").toEqual([250]);
	});

	it("L5c: a chapter pick after a paired device's move was adopted opens there; the adopted word is no local move", async () => {
		const first = open();
		first.session.controller.navigate(200, "jump");
		await settled();
		const devRev = stampOf(io.writes[0]) + 500;
		first.session.followDevice(350, devRev);
		await settled();
		expect(first.session.controller.word()).toBe(350);
		first.leave();
		await settled();
		const picked = devRev + 1_000;
		void recordOwnRevision(book.id, picked);
		const second = open({ ...book, wordPosition: 30, updatedAt: picked });
		second.session.considerRow({ wordPosition: 30, updatedAt: picked });
		await settled();
		expect(second.session.controller.word()).toBe(30);
		expect(written(), "nothing kept over the pick").toEqual([200]);
		second.leave();
	});

	it("L5c: a chapter picked after leaving while browsing opens there, not at the browsed spot", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		held.session.controller.jump(350);
		held.leave();
		await settled();
		const picked = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, picked);
		const reopened = open({ ...book, wordPosition: 40, updatedAt: picked });
		reopened.session.considerRow({ wordPosition: 40, updatedAt: picked });
		expect(reopened.session.controller.browseAnchor()).toBeNull();
		expect(reopened.session.controller.word()).toBe(40);
		expect(written()).toEqual([250]);
		reopened.leave();
	});

	it("L5c: after a push lowered the newest of the session's stamps, its older rows are still its own: a stale one moves nothing", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		held.session.controller.navigate(260, "jump");
		await settled();
		const [first, second] = io.writes.map(stampOf);
		held.session.considerRow({ wordPosition: 260, updatedAt: second });
		reportLoweredRevision(book.id, second, 5_500);
		void recordOwnRevision(book.id, first);
		held.session.considerRow({ wordPosition: 250, updatedAt: first });
		expect(held.session.controller.word()).toBe(260);
		held.leave();
	});

	it("L5c: a newer row of this device keeps the word RSVP plays, silently", async () => {
		const held = open();
		const rsvp = held.session.controller.rsvp();
		rsvp.word(210);
		await settled();
		const newer = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, newer);
		held.session.considerRow({ wordPosition: 30, updatedAt: newer });
		await settled();
		expect(held.session.controller.word()).toBe(210);
		expect(io.writes.at(-1)).toMatchObject({ word: 210 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(newer);
		expect(toast.info).not.toHaveBeenCalled();
		rsvp.exit();
		held.leave();
	});

	it("L5c: the session's own rows echoed back never move a reader that has not moved since", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		held.session.controller.navigate(260, "jump");
		await settled();
		const echo = stampOf(io.writes[0]);
		void recordOwnRevision(book.id, echo);
		held.session.considerRow({ wordPosition: 250, updatedAt: echo });
		await settled();
		expect(held.session.controller.word()).toBe(260);
		expect(written()).toEqual([250, 260]);
		held.leave();
	});

	it("L5c: an older row of this device, below the session's newest save, never moves it back", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		const older = stampOf(io.writes[0]) - 1;
		void recordOwnRevision(book.id, older);
		held.session.considerRow({ wordPosition: 30, updatedAt: older });
		await settled();
		expect(held.session.controller.word()).toBe(250);
		expect(written()).toEqual([250]);
		held.leave();
	});

	it("L5c: a newer row of this device keeps the word the voice speaks, silently", async () => {
		const held = open();
		const voice = held.session.controller.voice(() => {});
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(210);
		await settled();
		const newer = stampOf(io.writes[0]) + 1_000;
		void recordOwnRevision(book.id, newer);
		held.session.considerRow({ wordPosition: 30, updatedAt: newer });
		await settled();
		expect(held.session.controller.word()).toBe(210);
		expect(io.writes.at(-1)).toMatchObject({ word: 210 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(newer);
		expect(toast.info).not.toHaveBeenCalled();
		voice.stop();
		held.leave();
	});

	it("N10d: a newer row while browsing moves only the anchor: the view and browse stay, no toast", async () => {
		const held = open();
		held.session.controller.jump(350);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		await settled();
		expect(held.session.controller.browseAnchor()?.word).toBe(300);
		expect(held.session.controller.kept().word).toBe(350);
		expect(io.writes.map((w) => w.word)).toEqual([]);
		held.session.controller.back();
		expect(held.session.controller.word()).toBe(300);
		expect(toast.info).not.toHaveBeenCalled();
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

	it("N10q: keeps its own word over a newer row while RSVP is on or the voice speaks", async () => {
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

	it("N10t: with RSVP paused a pull is adopted and offered with Undo; with RSVP playing it is kept", async () => {
		const held = open();
		const { controller } = held.session;
		let playing = false;
		const rsvp = controller.rsvp({ show() {}, isPlaying: () => playing });
		const toasts = vi.mocked(toast.info).mock.calls.length;
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		await settled();
		expect(controller.word()).toBe(300);
		expect(vi.mocked(toast.info).mock.calls.length).toBe(toasts + 1);

		playing = true;
		held.session.considerRow({ wordPosition: 400, updatedAt: 7_000 });
		await settled();
		expect(controller.word()).toBe(300);
		rsvp.exit();
		held.leave();
	});

	it("N10t: a pull kept while RSVP plays ends the earlier pull's Undo: a later pull's Undo returns to the word before it", async () => {
		const held = open();
		const { controller } = held.session;
		let playing = false;
		const rsvp = controller.rsvp({ show() {}, isPlaying: () => playing });
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		await settled();
		playing = true;
		held.session.considerRow({ wordPosition: 350, updatedAt: 7_000 });
		await settled();
		playing = false;
		held.session.considerRow({ wordPosition: 380, updatedAt: 8_000 });
		await settled();
		expect(controller.word()).toBe(380);
		toastAction();
		expect(controller.word(), "not the word before the first pull").toBe(300);
		rsvp.exit();
		held.leave();
	});

	const dragTo = (state: { scrollTop: number; lineHeight: number }, word: number) => {
		state.scrollTop = word * state.lineHeight;
		return state.scrollTop;
	};

	it("N10e: a pull mid-gesture waits for its settle, which saves the user's scroll and keeps it over the pull", async () => {
		const held = open();
		const { controller } = held.session;
		const { view, state } = fakeView();
		controller.attach(view);
		controller.press();
		controller.scroll();
		dragTo(state, 140);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		expect(controller.word()).toBe(100);
		expect(toast.info).not.toHaveBeenCalled();
		controller.release();
		controller.scrollEnd(state.scrollTop);
		await vi.advanceTimersByTimeAsync(TAIL_MS);
		expect(controller.word()).toBe(140);
		expect(state.scrollTop).toBe(140 * state.lineHeight);
		expect(io.writes.at(-1)).toMatchObject({ word: 140 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		expect(toast.info).toHaveBeenLastCalledWith(
			"Newer position from another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Go there" }) }),
		);
		held.leave();
	});

	it("N26r: a pull while a turned page still slides in waits for the turn, which is saved and kept over the pull", async () => {
		const held = open();
		const { controller } = held.session;
		const { view, state } = fakeView();
		controller.attach(view);
		dragTo(state, 140);
		controller.turn(200);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		expect(controller.word()).toBe(100);
		await vi.advanceTimersByTimeAsync(200);
		expect(controller.word()).toBe(140);
		expect(io.writes.at(-1)).toMatchObject({ word: 140 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		expect(toast.info).toHaveBeenLastCalledWith(
			"Newer position from another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Go there" }) }),
		);
		held.leave();
	});

	it("N26t: a turn while the last turn's page still slides in goes on with that gesture: the row waiting for it is decided against the newest turn", async () => {
		const held = open();
		const { controller } = held.session;
		const { view, state } = fakeView();
		controller.attach(view);
		controller.turn(200);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		dragTo(state, 160);
		controller.turn(200);
		expect(controller.word(), "not adopted when the first turn moved nothing").toBe(100);
		await vi.advanceTimersByTimeAsync(200);
		expect(controller.word()).toBe(160);
		expect(io.writes.at(-1)).toMatchObject({ word: 160 });
		expect(toast.info).toHaveBeenLastCalledWith(
			"Newer position from another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Go there" }) }),
		);
		held.leave();
	});

	it("N10u: a row waiting for the finger to lift, written over by a later save of the reader's, is not followed", async () => {
		const held = open();
		const { controller } = held.session;
		controller.attach(fakeView().view);
		controller.press();
		const row = { wordPosition: 300, updatedAt: 6_000 };
		held.session.considerRow(row);
		io.held = Promise.resolve({ kind: "stale", row });
		controller.navigate(250, "word-tap");
		await settled();
		io.held = null;
		controller.navigate(260, "word-tap");
		await settled();
		expect(io.writes.at(-1)).toMatchObject({ word: 260, baseRev: 6_000 });
		controller.release();
		await settled();
		expect(controller.word()).toBe(260);
		expect(written()).toEqual([250, 260]);
		held.leave();
	});

	it("N10e: a pull under a finger that moved nothing is adopted once it lifts, and a second pull in the gesture replaces the first", async () => {
		const held = open();
		const { controller } = held.session;
		controller.attach(fakeView().view);
		controller.press();
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		held.session.considerRow({ wordPosition: 320, updatedAt: 7_000 });
		expect(controller.word()).toBe(100);
		controller.release();
		expect(controller.word()).toBe(320);
		expect(toast.info).toHaveBeenCalledTimes(1);
		expect(toast.info).toHaveBeenLastCalledWith(
			"Moved to where you left off on another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }),
		);
		toastAction();
		expect(controller.word()).toBe(100);
		held.leave();
	});

	it("N10e: leaving mid-gesture saves the user's scroll, then decides the pull with no toast", async () => {
		const held = open();
		const { controller } = held.session;
		const { view, state } = fakeView();
		controller.attach(view);
		controller.press();
		controller.scroll();
		dragTo(state, 140);
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		void controller.flush();
		held.leave();
		await settled();
		expect(controller.word()).toBe(140);
		expect(written()).toContain(140);
		expect(io.writes.at(-1)).toMatchObject({ word: 140 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		expect(toast.info).not.toHaveBeenCalled();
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

	it("a row a pull skipped for RSVP's own save keeps that save also after RSVP's own row came back", async () => {
		const held = open();
		const rsvp = held.session.controller.rsvp();
		rsvp.jump(200);
		rsvp.exit();
		await settled();
		const stamp = Math.max(io.writes[0].readStamp ?? 0, io.writes[0].baseRev + 1);
		held.session.considerRow({ wordPosition: 200, updatedAt: stamp });
		reportMissedPosition(book.id, { wordPosition: 300, updatedAt: stamp + 1_000 });
		await settled();
		expect(held.session.controller.word()).toBe(200);
		expect(written()).toEqual([200]);
		held.leave();
	});

	it("N10w: a move kept over a row a pull skipped while the last write is in flight is still written", async () => {
		const held = open();
		let land = () => {};
		io.held = new Promise((resolve) => {
			land = () => resolve({ kind: "written" });
		});
		held.session.controller.navigate(101, "jump");
		held.session.controller.navigate(102, "jump");
		const first = io.writes[0];
		reportMissedPosition(book.id, {
			wordPosition: 300,
			updatedAt: (first.baseRev + stampOf(first)) / 2,
		});
		io.held = null;
		land();
		await settled();
		expect(held.session.controller.word()).toBe(102);
		expect(written()).toEqual([101, 102]);
		held.leave();
	});

	/** A landed save of 90, then a failed one of 101: the DB holds 90, newer than the row it skips. */
	const failAfterLanded = async () => {
		const held = open();
		held.session.controller.navigate(90, "jump");
		await settled();
		const skippable = (book.updatedAt + stampOf(io.writes[0])) / 2;
		io.held = Promise.resolve({ kind: "failed" });
		held.session.controller.navigate(101, "jump");
		await settled();
		io.held = null;
		return { held, skippable };
	};

	it("N10w: a failed save kept over a row a pull skipped is still written", async () => {
		const { held, skippable } = await failAfterLanded();
		reportMissedPosition(book.id, { wordPosition: 300, updatedAt: skippable });
		await settled();
		expect(held.session.controller.word()).toBe(101);
		expect(written()).toEqual([90, 101, 101]);
		held.leave();
	});

	it("N10w: a skipped row on the reader's unsaved word does not count that word as saved", async () => {
		const { held, skippable } = await failAfterLanded();
		reportMissedPosition(book.id, { wordPosition: 101, updatedAt: skippable });
		await held.session.controller.flush();
		expect(written()).toEqual([90, 101, 101]);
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

	it("L5c: after a lowered revision of its own row, this device's chapter pick stamped in between is followed", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		const stamp = stampOf(io.writes[0]);
		held.session.considerRow({ wordPosition: 250, updatedAt: stamp });
		reportLoweredRevision(book.id, stamp, 5_500);
		void recordOwnRevision(book.id, 6_000);
		held.session.considerRow({ wordPosition: 30, updatedAt: 6_000 });
		expect(held.session.controller.word()).toBe(30);
		expect(toast.info).not.toHaveBeenCalled();
		held.leave();
	});

	it("L5: a mount that leaves at once, as a route transition's passing one does, saves nothing; the next keeps the word", async () => {
		open().leave();
		await settled();
		const next = open();
		expect(next.session.controller.word()).toBe(100);
		next.leave();
		await settled();
		expect(written()).toEqual([]);
	});

	it("L9: pagehide, hidden and pause in any order write an unsaved word once and a saved one never", async () => {
		const held = open();
		const pause = () => {
			for (const listener of io.pauses) listener();
		};
		window.dispatchEvent(new Event("pagehide"));
		hide();
		pause();
		await settled();
		expect(written()).toEqual([]);

		const rsvp = held.session.controller.rsvp();
		rsvp.word(120);
		rsvp.word(130);
		pause();
		hide();
		window.dispatchEvent(new Event("pagehide"));
		pause();
		await settled();
		expect(written()).toEqual([120, 130]);
		rsvp.exit();
		held.leave();
		await settled();
		expect(written()).toEqual([120, 130]);
	});

	it("I16, I16d, N17: a paired device's position moves the reader silently, is never pushed back, and its row is then seen", async () => {
		const held = open();
		const onWritten = vi.fn();
		held.session.onWritten(onWritten);
		held.session.followDevice(250, 6_000);
		expect(held.session.controller.word()).toBe(250);
		held.session.considerRow({ wordPosition: 250, updatedAt: 6_000 });
		held.leave();
		await settled();
		expect(toast.info).not.toHaveBeenCalled();
		expect(written()).toEqual([]);
		expect(onWritten).not.toHaveBeenCalled();
	});

	it("I16b: a device ahead of the DB but behind the reader's queued word keeps the reader's word and saves it again, silently", async () => {
		const held = open();
		const onWritten = vi.fn();
		held.session.onWritten(onWritten);
		held.session.controller.navigate(300, "jump");
		held.session.followDevice(250, 6_000);
		expect(held.session.controller.word()).toBe(300);
		held.leave();
		await settled();
		expect(toast.info).not.toHaveBeenCalled();
		expect(written().at(-1)).toBe(300);
		expect(onWritten).toHaveBeenLastCalledWith(300);
	});

	it("I16c: a device ahead of a backward move the reader has not landed yet wins silently", async () => {
		const held = open();
		held.session.controller.navigate(80, "jump");
		held.session.followDevice(250, 6_000);
		await settled();
		expect(held.session.controller.word()).toBe(250);
		expect(toast.info).not.toHaveBeenCalled();
		held.leave();
		await settled();
		expect(written()).toEqual([80]);
	});

	it("I16: a device ahead during RSVP moves nothing while it plays or pauses; RSVP that read on keeps its word at exit and offers Go there", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		await settled();
		held.session.followDevice(300, 6_000);
		rsvp.word(210);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		rsvp.word(220);
		rsvp.pause();
		await settled();
		expect(controller.word()).toBe(220);
		expect(written()).toEqual([200, 220]);
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(6_000);
		rsvp.exit();
		expect(controller.word()).toBe(220);
		await settled();
		expect(written().at(-1)).toBe(220);
		expect(toast.info).toHaveBeenCalledTimes(1);
		expect(toast.info).toHaveBeenCalledWith(
			"Newer position from another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Go there" }) }),
		);
		held.leave();
	});

	it("LESE-315 ac-1: a newer row offered instead of adopted is counted, and its Go there taken", async () => {
		const held = open();
		held.session.controller.navigate(320, "jump");
		held.session.considerRow({ wordPosition: 50, updatedAt: 7_000 });
		await settled();
		expect(countsSent()).toEqual({ offeredSync: 1 });
		toastAction();
		expect(countsSent()).toEqual({ takenSync: 1 });
		held.leave();
	});

	it("LESE-315 ac-1: a save the database refuses as older is counted, and the reader moves as it did without counting", async () => {
		const held = open();
		void recordOwnRevision(book.id, 6_000);
		io.held = Promise.resolve({ kind: "stale", row: { wordPosition: 40, updatedAt: 6_000 } });
		held.session.controller.navigate(250, "jump");
		await settled();
		expect(held.session.controller.word()).toBe(40);
		expect(countsSent()).toEqual({ staleSave: 1 });
		held.leave();
	});

	it("LESE-315 ac-3: a reporter that throws leaves the session saving and offering as it would", async () => {
		const sitting = async (throws: boolean) => {
			io.reportThrows = throws;
			io.writes.length = 0;
			const held = open({ ...book, id: `b${++n}` });
			held.session.controller.navigate(320, "jump");
			held.session.considerRow({ wordPosition: 50, updatedAt: 7_000 });
			await settled();
			expect(() => flushPositionCounts()).not.toThrow();
			toastAction();
			await vi.advanceTimersByTimeAsync(OWNER_SAVE_MS);
			const seen = { words: written(), word: held.session.controller.word() };
			held.leave();
			return seen;
		};
		const quiet = await sitting(false);
		expect(await sitting(true)).toEqual(quiet);
		expect(quiet.word).toBe(50);
	});

	it("LESE-315 ac-1: a paired device's position offered is counted, and its Go there taken", async () => {
		const held = open();
		const rsvp = held.session.controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		rsvp.word(220);
		rsvp.exit();
		await settled();
		expect(countsSent()).toEqual({ offeredDevice: 1 });
		toastAction();
		expect(countsSent()).toEqual({ takenDevice: 1 });
		held.leave();
	});

	it("I16: Go there after an RSVP stop is a jump to the device's word: nothing is saved and Back returns to the RSVP word", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		rsvp.word(220);
		rsvp.exit();
		await settled();
		const saved = written();
		expect(saved.at(-1)).toBe(220);
		toastAction();
		expect(controller.kept().word).toBe(300);
		expect(controller.browseAnchor()?.word).toBe(220);
		await settled();
		expect(written()).toEqual(saved);
		controller.back();
		expect(controller.word()).toBe(220);
		held.leave();
	});

	it("I16: a device that reports again while RSVP reads on is offered at its latest word: RSVP's word stays", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		rsvp.word(220);
		rsvp.pause();
		held.session.followDevice(320, 7_000);
		rsvp.exit();
		expect(controller.word()).toBe(220);
		await settled();
		expect(written().at(-1)).toBe(220);
		expect(toast.info).toHaveBeenCalledTimes(1);
		toastAction();
		expect(controller.kept().word).toBe(320);
		held.leave();
	});

	it("I16: a device ahead during RSVP that read nothing meanwhile is offered too: an RSVP stop never moves the reader on its own", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		await settled();
		held.session.followDevice(300, 6_000);
		rsvp.pause();
		rsvp.exit();
		expect(controller.word()).toBe(200);
		await settled();
		expect(written().at(-1)).toBe(200);
		expect(toast.info).toHaveBeenCalledTimes(1);
		held.leave();
	});

	it("I16: a device ahead that RSVP read past meanwhile is dropped at exit: no move, no offer", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		rsvp.word(310);
		rsvp.exit();
		expect(controller.word()).toBe(310);
		await settled();
		expect(written().at(-1)).toBe(310);
		expect(toast.info).not.toHaveBeenCalled();
		held.leave();
	});

	it("I16b: a device that moved back behind RSVP's word while an earlier move waited is the one decided: the reader stays", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		held.session.followDevice(150, 7_000);
		rsvp.exit();
		expect(controller.word()).toBe(200);
		await settled();
		expect(written().at(-1)).toBe(200);
		held.leave();
	});

	it("I16v: a device ahead while the voice speaks is decided when the voice pauses or stops: ahead is offered as Go there, behind keeps it", async () => {
		const held = open();
		const { controller } = held.session;
		const voice = controller.voice(() => {});
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(210);
		await settled();
		held.session.followDevice(350, 6_000);
		expect(controller.word()).toBe(210);
		voice.pause();
		expect(controller.word(), "the pause stays on the spoken word").toBe(210);
		expect(toast.info).toHaveBeenCalledTimes(1);
		toastAction();
		expect(controller.kept().word).toBe(350);
		expect(controller.browseAnchor()?.word, "Back returns to the paused voice's word").toBe(210);
		voice.stop();
		vi.mocked(toast.info).mockClear();

		const again = controller.voice(() => {});
		held.session.followDevice(360, 7_000);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		again.spoken(390);
		again.stop();
		expect(controller.word()).toBe(390);
		await settled();
		expect(written().at(-1)).toBe(390);
		expect(toast.info).not.toHaveBeenCalled();
		held.leave();
	});

	it("L5c, I16: a newer row of this device's other writer replaces a device move waiting on RSVP", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		const newer = Math.max(6_000, ...io.writes.map(stampOf)) + 1_000;
		void recordOwnRevision(book.id, newer);
		held.session.considerRow({ wordPosition: 40, updatedAt: newer });
		expect(controller.word(), "RSVP keeps its word").toBe(200);
		rsvp.exit();
		expect(controller.word()).toBe(200);
		expect(toast.info).not.toHaveBeenCalled();
		held.leave();
	});

	it("I16: the reader's own row echoed back while a device move waits on RSVP does not cancel its offer", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		const echo = stampOf(io.writes.at(-1) as PositionWriteInput);
		void recordOwnRevision(book.id, echo);
		held.session.considerRow({ wordPosition: 200, updatedAt: echo });
		rsvp.exit();
		expect(controller.word()).toBe(200);
		toastAction();
		expect(controller.kept().word).toBe(300);
		held.leave();
	});

	it("I16v: Go there with the voice paused browses: Back returns to the voice's word and saves nothing", async () => {
		const held = open();
		const { controller } = held.session;
		const voice = controller.voice(() => {});
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(210);
		held.session.followDevice(350, 6_000);
		voice.pause();
		await settled();
		const saves = written().length;
		toastAction();
		controller.back();
		expect(controller.kept().word, "Back shows the voice's word").toBe(210);
		expect(controller.browseAnchor()).toBeNull();
		expect(voice.resume()).toBe(210);
		await settled();
		expect(written()).toHaveLength(saves);
		held.leave();
	});

	it("I16v: after Go there with the voice paused, a resume reads on behind the view and Read here moves the voice there", async () => {
		const held = open();
		const { controller } = held.session;
		const moveVoice = vi.fn();
		const voice = controller.voice(moveVoice);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(210);
		held.session.followDevice(350, 6_000);
		voice.pause();
		toastAction();
		expect(voice.resume(), "the voice reads on from its own word").toBe(210);
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(211);
		expect(controller.kept().word, "the view stays where Go there took it").toBe(350);
		expect(controller.word(), "the voice's word is the position").toBe(211);
		controller.readFromHere();
		expect(moveVoice).toHaveBeenLastCalledWith(350);
		expect(controller.word(), "the device's word, which the DB already holds").toBe(350);
		expect(controller.browseAnchor()).toBeNull();
		held.leave();
	});

	it("I16v: a device ahead while the voice speaks is offered when the voice stops without a pause", async () => {
		const held = open();
		const { controller } = held.session;
		const voice = controller.voice(() => {});
		vi.advanceTimersByTime(OWNER_SAVE_MS);
		voice.spoken(210);
		held.session.followDevice(350, 6_000);
		expect(controller.word()).toBe(210);
		voice.stop();
		expect(controller.word(), "the stop stays on the spoken word").toBe(210);
		toastAction();
		expect(controller.kept().word).toBe(350);
		expect(controller.browseAnchor()?.word, "Back returns to the spoken word").toBe(210);
		held.leave();
	});

	it("I16: a device position during a gesture waits for its end and is decided against the word the gesture saved", async () => {
		const held = open();
		const { controller } = held.session;
		const { view, state } = fakeView();
		controller.attach(view);
		controller.press();
		controller.scroll();
		dragTo(state, 140);
		held.session.followDevice(250, 6_000);
		expect(controller.word()).toBe(100);
		controller.release();
		controller.scrollEnd(state.scrollTop);
		vi.advanceTimersByTime(TAIL_MS);
		expect(controller.word()).toBe(250);

		controller.press();
		controller.scroll();
		dragTo(state, 300);
		held.session.followDevice(260, 7_000);
		controller.release();
		controller.scrollEnd(state.scrollTop);
		await vi.advanceTimersByTimeAsync(TAIL_MS);
		expect(controller.word()).toBe(300);
		expect(written().at(-1)).toBe(300);
		expect(toast.info).not.toHaveBeenCalled();
		held.leave();
	});

	it("I16: a device ahead while Quick RSVP plays this book is offered when the window registers again stopped, and waits while it registers again playing", async () => {
		const held = open();
		const { controller } = held.session;
		let isPlaying = true;
		const isPlayingNow = () => isPlaying;
		const stop = held.session.setIsPlayingElsewhere(isPlayingNow);
		held.session.followDevice(300, 6_000);
		stop();
		const stopPlaying = held.session.setIsPlayingElsewhere(isPlayingNow);
		expect(toast.info).not.toHaveBeenCalled();
		isPlaying = false;
		stopPlaying();
		const stopStopped = held.session.setIsPlayingElsewhere(isPlayingNow);
		expect(controller.word()).toBe(100);
		expect(toast.info).toHaveBeenCalledTimes(1);

		isPlaying = true;
		stopStopped();
		const stopAgain = held.session.setIsPlayingElsewhere(isPlayingNow);
		held.session.followDevice(320, 7_000);
		isPlaying = false;
		stopAgain();
		expect(toast.info).toHaveBeenCalledTimes(1);
		held.session.setIsPlayingElsewhere(isPlayingNow);
		expect(controller.word()).toBe(100);
		expect(toast.info).toHaveBeenCalledTimes(2);
		toastAction();
		expect(controller.kept().word).toBe(320);
		held.leave();
	});

	it("I16: a later device move replaces the waiting one, and a newer row seen meanwhile supersedes it", async () => {
		const held = open();
		const { controller } = held.session;
		const rsvp = controller.rsvp();
		rsvp.jump(200);
		held.session.followDevice(300, 6_000);
		held.session.followDevice(320, 7_000);
		rsvp.exit();
		expect(controller.word()).toBe(200);
		expect(toast.info).toHaveBeenCalledTimes(1);
		toastAction();
		expect(controller.kept().word).toBe(320);
		controller.readFromHere();

		const again = controller.rsvp();
		again.jump(330);
		held.session.followDevice(380, 8_000);
		held.session.considerRow({ wordPosition: 340, updatedAt: 9_000 });
		again.exit();
		expect(controller.word()).toBe(330);
		held.leave();
	});

	it("N10, N10c, N10j: a newer pull while idle, also after a move, a suspend and a resume, adopts with an Undo toast; leaving writes nothing new", async () => {
		const held = open();
		held.session.considerRow({ wordPosition: 150, updatedAt: 5_500 });
		expect(held.session.controller.word()).toBe(150);
		held.session.controller.navigate(250, "jump");
		await settled();
		hide();
		held.session.considerRow({ wordPosition: 300, updatedAt: 9_000 });
		expect(held.session.controller.word()).toBe(300);
		expect(toast.info).toHaveBeenLastCalledWith(
			"Moved to where you left off on another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }),
		);
		held.leave();
		await settled();
		expect(written()).toEqual([250]);
	});

	it("N10c: a newer row that arrives while the session opens, before its view attaches, is adopted with an Undo toast; the view then opens on it and nothing is written", async () => {
		const held = open();
		held.session.considerRow({ wordPosition: 300, updatedAt: 9_000 });
		expect(held.session.controller.word()).toBe(300);
		expect(toast.info).toHaveBeenLastCalledWith(
			"Moved to where you left off on another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }),
		);
		const { view, state } = fakeView();
		const detach = held.session.controller.attach(view);
		expect(view.sample()?.word).toBe(300);
		expect(state.seeks).toBe(1);
		detach();
		held.leave();
		await vi.advanceTimersByTimeAsync(RELEASE_GRACE_MS);
		expect(written()).toEqual([]);
	});

	it("N10k: two pulls while idle are both adopted", async () => {
		const held = open();
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		held.session.considerRow({ wordPosition: 320, updatedAt: 7_000 });
		expect(held.session.controller.word()).toBe(320);
		held.leave();
		await settled();
		expect(written()).toEqual([]);
	});

	it("N10l, N10o: a second adopt within 10 s replaces the toast, and Undo goes back to the word before the first and saves it", async () => {
		const held = open();
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		vi.advanceTimersByTime(5_000);
		held.session.considerRow({ wordPosition: 320, updatedAt: 7_000 });
		const ids = vi.mocked(toast.info).mock.calls.map(([, options]) => options?.id);
		expect(ids).toHaveLength(2);
		expect(ids[1]).toBe(ids[0]);
		toastAction();
		expect(held.session.controller.word()).toBe(100);
		await settled();
		expect(written()).toEqual([100]);
		held.leave();
	});

	it("N10s: moving on after an adopt ends its Undo; a scroll the reader did not make leaves it", async () => {
		const held = open();
		held.session.considerRow({ wordPosition: 300, updatedAt: 6_000 });
		held.session.controller.navigate(330, "foreign-scroll");
		expect(toast.dismiss).not.toHaveBeenCalled();
		held.session.controller.navigate(340, "jump");
		expect(toast.dismiss).toHaveBeenCalledTimes(1);
		held.session.controller.navigate(350, "jump");
		expect(toast.dismiss, "an ended Undo is dismissed once").toHaveBeenCalledTimes(1);
		held.leave();
	});

	it("N10b, N10m, N10p: a newer row after a move of the reader's own keeps its word above it, and Go there jumps there and saves it", async () => {
		const held = open();
		held.session.controller.navigate(320, "jump");
		held.session.considerRow({ wordPosition: 50, updatedAt: 7_000 });
		await settled();
		expect(held.session.controller.word()).toBe(320);
		expect(io.writes.at(-1)).toMatchObject({ word: 320 });
		expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(7_000);
		expect(toast.info).toHaveBeenLastCalledWith(
			"Newer position from another device",
			expect.objectContaining({ action: expect.objectContaining({ label: "Go there" }) }),
		);
		toastAction();
		await settled();
		expect(held.session.controller.word()).toBe(50);
		expect(io.writes.at(-1)).toMatchObject({ word: 50 });
		held.leave();
	});

	it("N10f: its own write coming back as a row moves nothing, writes nothing and shows no toast", async () => {
		const held = open();
		held.session.controller.navigate(250, "jump");
		await settled();
		const [write] = io.writes;
		const stamp = Math.max(write.readStamp ?? write.baseRev + 1, write.baseRev + 1);
		held.session.considerRow({ wordPosition: 250, updatedAt: stamp });
		held.leave();
		await settled();
		expect(held.session.controller.word()).toBe(250);
		expect(written()).toEqual([250]);
		expect(toast.info).not.toHaveBeenCalled();
	});

	it("N10n: repeated conflicts each save the reader's word above the newer row, with rising revisions", async () => {
		const held = open();
		// Each row is newer than the reader's last write, stamped by the clock.
		const later = Date.now() + 60_000;
		for (const [word, theirs, rev] of [
			[320, 50, later],
			[330, 60, later + 1_000],
			[340, 70, later + 2_000],
		]) {
			held.session.controller.navigate(word, "jump");
			held.session.considerRow({ wordPosition: theirs, updatedAt: rev });
			await settled();
			expect(io.writes.at(-1)).toMatchObject({ word });
			expect(io.writes.at(-1)?.baseRev).toBeGreaterThanOrEqual(rev);
		}
		const revs = io.writes.map((w) => w.baseRev);
		expect(revs).toEqual([...revs].sort((a, b) => a - b));
		expect(io.writes).toHaveLength(6);
		held.leave();
	});
});
