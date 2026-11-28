// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushOpenPositions } from "../../../services/position-flush";
import { settleLeftovers, testWriter, tick } from "./fakes";

afterEach(settleLeftovers);

describe("save writer (ac-2)", () => {
	it("writes only the newest of the saves queued behind a write in flight", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "settle");
		writer.save(103, "settle");
		writer.save(104, "settle");
		expect(writes.words()).toEqual([101]);
		writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(writes.words()).toEqual([101, 104]);
	});

	it("writes nothing for the word the row already holds, in flight or landed", async () => {
		const { writer, writes } = testWriter();
		writer.save(100, "settle");
		expect(writes.calls).toHaveLength(0);
		writer.save(101, "settle");
		writer.save(101, "settle");
		writes.calls[0].settle({ kind: "written" });
		await tick();
		writer.save(101, "settle");
		expect(writes.words()).toEqual([101]);
	});

	it("writes nothing more when the newest save is the word that landed", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "settle");
		writer.save(101, "settle");
		writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(writes.words()).toEqual([101]);
	});

	it("going back to the word in flight keeps that newest save for a write that comes back stale", async () => {
		const { writer, writes, clock } = testWriter();
		writer.save(101, "settle");
		clock.advance(1000);
		writer.save(102, "settle");
		clock.advance(500);
		writer.save(101, "settle");
		writes.calls[0].settle({ kind: "stale", row: { wordPosition: 500, updatedAt: 10_500 } });
		await tick();
		expect(writes.words()).toEqual([101, 101]);
		expect(writes.calls[1].input.readAt).toBe(11_500);
	});

	it("does not retry a failed save over a position adopted while it was in flight", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.adopt(300, 20_000);
		writes.calls[0].settle({ kind: "failed" });
		await tick();
		await writer.flush();
		expect(writes.words()).toEqual([101]);
	});

	it("N10v: a write landing after an older position adopted on its way leaves its own word in the row, so a move back to the adopted word is written", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.adopt(300, writes.calls[0].input.baseRev);
		writes.calls[0].settle({ kind: "written" });
		await tick();
		writer.save(300, "jump");
		expect(writes.words()).toEqual([101, 300]);
	});

	it("N10w: a move kept over a skipped row while the last write is in flight is still written", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		const { stamp, input } = writes.calls[0];
		writer.skipped((input.baseRev + stamp) / 2);
		writer.save(102, "kept-local");
		writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(writes.words()).toEqual([101, 102]);
	});

	it("a row a pull skipped leaves the word to write and builds the next write above its revision", () => {
		const { writer, writes } = testWriter();
		writer.skipped(20_000);
		writer.save(100, "settle");
		expect(writes.calls).toHaveLength(0);
		writer.save(101, "settle");
		expect(writes.calls[0].input.baseRev).toBe(20_000);
	});

	it("N10x: a failed save after a write that landed under a row adopted on its way is retried over that row", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		const adoptedRev = writes.calls[0].stamp + 500;
		writer.adopt(300, adoptedRev);
		writes.calls[0].settle({ kind: "written" });
		await tick();
		writer.save(102, "jump");
		writes.calls[1].settle({ kind: "failed" });
		await tick();
		const flushed = writer.flush();
		expect(writes.words()).toEqual([101, 102, 102]);
		expect(writes.calls[2].input.baseRev).toBe(adoptedRev);
		writes.calls[2].settle({ kind: "written" });
		expect(await flushed).toBe(true);
	});

	it("flushes the queued tail and resolves only once it landed", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "unmount");
		let flushed = false;
		void writer.flush().then(() => {
			flushed = true;
		});
		writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(flushed).toBe(false);
		expect(writes.words()).toEqual([101, 102]);
		writes.calls[1].settle({ kind: "written" });
		await tick();
		expect(flushed).toBe(true);
	});

	it("is drained by the shared sign-out flush until disposed", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "settle");
		const shared = flushOpenPositions(1000);
		writes.calls[0].settle({ kind: "written" });
		await tick();
		writes.calls[1].settle({ kind: "written" });
		await shared;
		expect(writes.words()).toEqual([101, 102]);
		await writer.dispose();
	});

	it("keeps a failed newest save and writes it again on flush, with its read time", async () => {
		const { writer, writes, clock } = testWriter();
		writer.save(101, "settle");
		const readAt = writes.calls[0].input.readAt;
		writes.calls[0].settle({ kind: "failed" });
		await tick();
		clock.advance(5000);
		const flushed = writer.flush();
		expect(writes.words()).toEqual([101, 101]);
		expect(writes.calls[1].input.readAt).toBe(readAt);
		expect(writes.calls[1].input.baseRev).toBe(1000);
		writes.calls[1].settle({ kind: "written" });
		await flushed;
	});

	it("stamps a queued save when it was read, not when it is written", async () => {
		const { writer, writes, clock } = testWriter();
		writer.save(101, "settle");
		clock.advance(5000);
		writer.save(102, "settle");
		clock.advance(60_000);
		writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(writes.calls[1].input).toMatchObject({ word: 102, readAt: 15_000, readStamp: 15_000 });
	});

	it("carries the content revision and builds each write on the previous stamp", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "settle");
		writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(writes.calls.map((c) => c.input.contentRev)).toEqual([3, 3]);
		expect(writes.calls[1].input.baseRev).toBe(writes.calls[0].stamp);
	});

	it("after a newer row won, drops a queued save read before it and reports the row", async () => {
		const onStale = vi.fn();
		const { writer, writes, clock } = testWriter({ onStale });
		writer.save(101, "settle");
		clock.advance(1000);
		writer.save(102, "settle");
		const row = { wordPosition: 500, updatedAt: 12_000 };
		writes.calls[0].settle({ kind: "stale", row });
		await tick();
		expect(writes.words()).toEqual([101]);
		expect(onStale).toHaveBeenCalledWith(row);
	});

	it("after a newer row won, still writes a queued save read after it, over that row", async () => {
		const onStale = vi.fn();
		const { writer, writes, clock } = testWriter({ onStale });
		writer.save(101, "settle");
		clock.advance(3000);
		writer.save(102, "settle");
		writes.calls[0].settle({ kind: "stale", row: { wordPosition: 500, updatedAt: 12_000 } });
		await tick();
		expect(writes.words()).toEqual([101, 102]);
		expect(writes.calls[1].input.baseRev).toBe(12_000);
		expect(onStale).not.toHaveBeenCalled();
	});

	it("L11h: by default a queued save goes to the pending entry with the stamp it was read at", () => {
		const handOff = vi.fn();
		const { writer, writes } = testWriter({ handOff, keepQueued: undefined });
		writer.save(101, "settle");
		writer.save(102, "settle", { at: 20_000 });
		expect(writes.words()).toEqual([101]);
		expect(handOff).toHaveBeenCalledWith({
			word: 102,
			source: "settle",
			readAt: 20_000,
			readStamp: 20_000,
		});
	});

	it("adopting a word another device wrote makes saving it a no-op", () => {
		const { writer, writes } = testWriter();
		writer.adopt(300, 20_000);
		writer.save(300, "settle");
		expect(writes.calls).toHaveLength(0);
		writer.save(301, "settle");
		expect(writes.calls[0].input.baseRev).toBe(20_000);
	});
});

describe("save writer: a failed write is never the end (must-fix 1)", () => {
	it("retries the newest failed save on its own, a bounded number of times", async () => {
		const { writer, writes, timers } = testWriter({ retryDelaysMs: [100, 200] });
		writer.save(101, "settle");
		writes.calls[0].settle({ kind: "failed" });
		await tick();
		expect(timers.delays()).toEqual([100]);
		timers.fireNext();
		expect(writes.words()).toEqual([101, 101]);
		writes.calls[1].settle({ kind: "failed" });
		await tick();
		timers.fireNext();
		writes.calls[2].settle({ kind: "failed" });
		await tick();
		expect(writes.words()).toEqual([101, 101, 101]);
		expect(timers.delays()).toEqual([]);
	});

	it("a newer save replaces the failed one instead of retrying it", async () => {
		const { writer, writes, timers } = testWriter();
		writer.save(101, "settle");
		writes.calls[0].settle({ kind: "failed" });
		await tick();
		writer.save(102, "settle");
		expect(timers.delays()).toEqual([]);
		expect(writes.words()).toEqual([101, 102]);
	});

	it("a flush during a write that then fails retries it and resolves only once it landed", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		let result: boolean | undefined;
		void writer.flush().then((r) => {
			result = r;
		});
		writes.calls[0].settle({ kind: "failed" });
		await tick();
		expect(result).toBeUndefined();
		expect(writes.words()).toEqual([101, 101]);
		writes.calls[1].settle({ kind: "written" });
		await tick();
		expect(result).toBe(true);
	});

	it("a flush whose retries keep failing reports the failure", async () => {
		const { writer, writes } = testWriter();
		writer.save(101, "settle");
		const flushed = writer.flush();
		for (let i = 0; i < 3; i++) {
			writes.calls[i].settle({ kind: "failed" });
			await tick();
		}
		expect(await flushed).toBe(false);
		expect(writes.words()).toEqual([101, 101, 101]);
	});

	it("dispose does not hang on a wedged write and hands the newest save to the pending entry", async () => {
		const { writer, writes, timers, handedOff } = testWriter();
		writer.save(101, "settle");
		writer.save(102, "unmount");
		let disposed = false;
		void writer.dispose().then(() => {
			disposed = true;
		});
		await tick();
		expect(disposed).toBe(false);
		timers.fireNext();
		await tick();
		expect(disposed).toBe(true);
		expect(handedOff).toEqual([102]);
		expect(writes.words()).toEqual([101]);
	});

	it("dispose hands a save that still failed to the pending entry", async () => {
		const { writer, writes, handedOff } = testWriter();
		writer.save(101, "settle");
		const disposed = writer.dispose();
		for (let i = 0; i < 3; i++) {
			writes.calls[i].settle({ kind: "failed" });
			await tick();
		}
		await disposed;
		expect(handedOff).toEqual([101]);
	});

	it("dispose after a landed write hands nothing over", async () => {
		const { writer, writes, handedOff } = testWriter();
		writer.save(101, "settle");
		const disposed = writer.dispose();
		writes.calls[0].settle({ kind: "written" });
		await disposed;
		expect(handedOff).toEqual([]);
	});
});
