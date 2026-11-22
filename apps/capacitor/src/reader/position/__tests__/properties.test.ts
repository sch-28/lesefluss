// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import {
	decideExternalPosition,
	type ExternalPositionState,
} from "../../../pages/reader/external-position";
import { flushOpenPositions } from "../../../services/position-flush";
import { createPositionController } from "../controller";
import { ARMED_QUIET_MS, createIntent, MAX_IDLE_LIVE_MS } from "../intent";
import type { RsvpOwner, VoiceOwner } from "../owners";
import type { ScrollVerdict } from "../types";
import { fakeClock, fakeView, settleLeftovers, testWriter } from "./fakes";

/**
 * The property groups P and W of §17: each holds over RUNS random sequences
 * from a fixed seed. A failure names the seed and the run, so it replays.
 */
afterEach(settleLeftovers);

const RUNS = 1000;
const WORDS = 100_000;
const START = 50_000;

type Rng = { next(): number; int(lo: number, hi: number): number; pick<T>(items: readonly T[]): T };

function mulberry32(seed: number): Rng {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
	return { next, int, pick: (items) => items[int(0, items.length - 1)] };
}

async function forAll(seed: number, property: (rng: Rng, run: number) => Promise<void> | void) {
	for (let run = 0; run < RUNS; run++) {
		const rng = mulberry32(seed * 100_003 + run);
		try {
			await property(rng, run);
		} catch (error) {
			throw Object.assign(new Error(`seed ${seed}, run ${run}: ${(error as Error).message}`), {
				cause: error,
			});
		}
	}
}

const drain = () => new Promise<void>((resolve) => setImmediate(resolve));

type Outcome = "written" | "failed" | "stale";

/** A controller over a fake view and a writer whose writes the sequence lands by hand. */
function world(rng: Rng, outcomes: readonly Outcome[] = ["written", "failed"]) {
	const clock = fakeClock();
	let staleCalls = 0;
	const { writer, writes, timers, handedOff } = testWriter({
		persistedWord: START,
		now: clock.now,
		onStale: () => staleCalls++,
	});
	const c = createPositionController({ word: START, wordCount: WORDS, writer, now: clock.now });
	const { view, state } = fakeView();
	const emitted: number[] = [];
	c.subscribe((word) => emitted.push(word));
	const detaches = [c.attach(view)];
	const db = { word: START, stamps: [] as number[] };
	let landed = 0;
	const results: Outcome[] = [];
	let staleOutcomes = 0;
	let maxInFlight = 0;
	const handles = { rsvp: [] as RsvpOwner[], voice: [] as VoiceOwner[] };
	let current: "view" | "rsvp" | "voice" = "view";

	const inFlight = () => writes.calls.length - landed;
	const settle = (kind: Outcome) => {
		const call = writes.calls[landed];
		if (!call) return;
		results[landed] = kind;
		landed++;
		if (kind === "written") {
			db.word = call.input.word;
			db.stamps.push(call.stamp);
			call.settle({ kind });
		} else if (kind === "stale") {
			staleOutcomes++;
			const row = { wordPosition: rng.int(0, WORDS - 1), updatedAt: call.stamp + rng.int(1, 5000) };
			db.word = row.wordPosition;
			db.stamps.push(row.updatedAt);
			call.settle({ kind, row });
		} else {
			call.settle({ kind });
		}
	};
	// Every word an input of the user put on top or chose, kept apart from the controller.
	const chosen = new Set([START]);
	const choose = (word: number) => {
		chosen.add(word);
		return word;
	};
	const near = (spread: number) =>
		choose(Math.min(Math.max(c.kept().word + rng.int(-spread, spread), 0), WORDS - 1));
	const scrollTo = (word: number) => {
		c.wheel();
		state.scrollTop = word * state.lineHeight;
		c.scroll();
		c.scrollEnd(state.scrollTop);
	};
	const drag = () => {
		c.press();
		const steps = rng.int(1, 4);
		for (let i = 0; i < steps; i++) {
			state.scrollTop = near(60) * state.lineHeight;
			c.scroll();
			if (rng.next() < 0.3) c.scrollEnd(state.scrollTop);
		}
		c.release();
		if (rng.next() < 0.6) {
			state.scrollTop = near(80) * state.lineHeight;
			c.scroll();
			c.scrollEnd(state.scrollTop);
		}
	};

	const ops: Record<string, () => void> = {
		read() {
			clock.advance(45_000);
			scrollTo(near(400));
		},
		skim() {
			clock.advance(rng.int(50, 500));
			scrollTo(near(1500));
		},
		drag() {
			clock.advance(rng.int(0, 45_000));
			drag();
		},
		wheelOnly: () => c.wheel(),
		relayout() {
			state.lineHeight = rng.int(15, 30);
			c.relayout();
			c.scroll();
			c.scrollEnd(state.scrollTop);
		},
		navigate: () => c.navigate(choose(rng.int(0, WORDS - 1)), "jump"),
		jump: () => c.jump(choose(rng.int(0, WORDS - 1))),
		back: () => c.back(),
		readFromHere: () => c.readFromHere(),
		remount() {
			detaches.push(c.attach(view));
		},
		rsvp() {
			handles.rsvp.push(c.rsvp());
			current = "rsvp";
		},
		rsvpWord() {
			const rsvp = handles.rsvp.at(-1);
			if (current !== "rsvp" || !rsvp) return;
			clock.advance(rng.int(100, 1500));
			if (rng.next() < 0.8) rsvp.word(near(5));
			else rsvp.jump(near(300));
		},
		rsvpEnd() {
			const rsvp = handles.rsvp.at(-1);
			if (current !== "rsvp" || !rsvp) return;
			if (rng.next() < 0.5) rsvp.pause();
			else {
				rsvp.exit();
				current = "view";
			}
		},
		voice() {
			handles.voice.push(c.voice(() => {}));
			current = "voice";
		},
		spoken() {
			const voice = handles.voice.at(-1);
			if (current !== "voice" || !voice) return;
			clock.advance(rng.int(100, 1500));
			voice.spoken(near(5));
		},
		voiceControl() {
			const voice = handles.voice.at(-1);
			if (current !== "voice" || !voice) return;
			const pick = rng.int(0, 2);
			if (pick === 0) voice.pause();
			else if (pick === 1) voice.resume();
			else {
				voice.stop();
				current = "view";
			}
		},
		settle: () => settle(rng.pick(outcomes)),
		wait: () => clock.advance(rng.int(0, 3000)),
		retry: () => timers.fireNext(),
	};
	const names = Object.keys(ops);
	const weights = names.map((name) => (name === "settle" ? 6 : name === "read" ? 3 : 1));
	const total = weights.reduce((a, b) => a + b, 0);

	const randomOp = () => {
		let roll = rng.next() * total;
		for (let i = 0; i < names.length; i++) {
			roll -= weights[i];
			if (roll < 0) return names[i];
		}
		return names[0];
	};

	async function step(name = randomOp()) {
		ops[name]();
		await drain();
		maxInFlight = Math.max(maxInFlight, inFlight());
		return name;
	}

	async function steps(count = rng.int(5, 40)) {
		for (let i = 0; i < count; i++) await step();
	}

	/** Lands every write while the shared flush runs, the way an app pause does. */
	async function flushAll() {
		let finished = false;
		const done = flushOpenPositions(60_000).then(() => {
			finished = true;
		});
		while (!finished) {
			while (inFlight() > 0) settle("written");
			await drain();
		}
		await done;
	}

	/** Disposes with the writer's wait timer fired: what is still in flight stays wedged. */
	async function disposeWedged() {
		let finished = false;
		const done = c.dispose().then(() => {
			finished = true;
		});
		while (!finished) {
			timers.fireNext();
			await drain();
		}
		await done;
	}

	async function dispose() {
		let finished = false;
		const done = c.dispose().then(() => {
			finished = true;
		});
		while (!finished) {
			while (inFlight() > 0) settle("written");
			timers.fireNext();
			await drain();
		}
		await done;
	}

	return {
		c,
		state,
		db,
		chosen,
		writes,
		emitted,
		handedOff,
		handles,
		detaches,
		clock,
		ops,
		step,
		steps,
		settle,
		flushAll,
		dispose,
		disposeWedged,
		inFlight,
		results,
		staleCalls: () => staleCalls,
		staleOutcomes: () => staleOutcomes,
		maxInFlight: () => maxInFlight,
		owner: () => current,
	};
}

const snapshot = (w: ReturnType<typeof world>) => ({
	word: w.c.word(),
	kept: w.c.kept(),
	anchor: w.c.browseAnchor(),
	calls: w.writes.calls.length,
	emitted: w.emitted.length,
	scrollTop: w.state.scrollTop,
});

describe("§17 properties P: the position state machine", () => {
	it("P1: after any sequence, a flush that lands leaves the DB at the reader's position", async () => {
		await forAll(1, async (rng) => {
			const w = world(rng);
			await w.steps();
			await w.flushAll();
			expect(w.db.word).toBe(w.c.word());
			expect(
				w.chosen,
				"the DB holds a word the user chose, never one sampled from a relayout",
			).toContain(w.db.word);
			await w.dispose();
		});
	});

	it("P2: no write repeats the word of the write before it unless that one did not land", async () => {
		await forAll(2, async (rng) => {
			const w = world(rng);
			await w.steps();
			await w.flushAll();
			const calls = w.writes.calls;
			expect(calls[0]?.input.word).not.toBe(START);
			for (let i = 1; i < calls.length; i++) {
				if (calls[i].input.word === calls[i - 1].input.word)
					expect(w.results[i - 1]).not.toBe("written");
			}
			await w.dispose();
		});
	});

	it("P2: nothing is written while the position does not move", async () => {
		await forAll(22, async (rng) => {
			const w = world(rng);
			const still = ["wheelOnly", "relayout", "back", "readFromHere", "remount", "wait", "retry"];
			for (let i = rng.int(5, 30); i > 0; i--) {
				const name = rng.pick([...still, "rsvp", "rsvpEnd", "voice", "voiceControl"]);
				await w.step(name);
			}
			await w.flushAll();
			expect(w.writes.calls).toHaveLength(0);
			await w.dispose();
		});
	});

	it("P3: a stale RSVP or voice handle and an old mount's detach leave the state equal", async () => {
		await forAll(3, async (rng) => {
			const w = world(rng);
			await w.steps();
			const before = snapshot(w);
			const word = rng.int(0, WORDS - 1);
			const owner = w.owner();
			for (const rsvp of owner === "rsvp" ? w.handles.rsvp.slice(0, -1) : w.handles.rsvp) {
				rsvp.word(word);
				rsvp.jump(word);
				rsvp.pause();
				rsvp.exit();
			}
			for (const voice of owner === "voice" ? w.handles.voice.slice(0, -1) : w.handles.voice) {
				voice.spoken(word);
				voice.pause();
				voice.resume();
				voice.stop();
			}
			for (const detach of w.detaches.slice(0, -1)) detach();
			await drain();
			expect(JSON.stringify(snapshot(w))).toBe(JSON.stringify(before));
			await w.dispose();
		});
	});

	it("P4: writes that never come back, then dispose: the word handed on is the last word emitted", async () => {
		await forAll(4, async (rng) => {
			const w = world(rng);
			await w.steps();
			await w.disposeWedged();
			// Read after dispose: a gesture still open there is the user's and settles first (L6).
			const last = w.c.word();
			const recovered = w.handedOff.at(-1) ?? w.db.word;
			expect(recovered).toBe(last);
			expect(w.chosen).toContain(recovered);
			if (w.emitted.length > 0) expect(w.emitted.at(-1)).toBe(last);
		});
	});

	it("P5: landed revisions strictly increase, one write in flight, and only the newest save waits", async () => {
		await forAll(5, async (rng) => {
			const w = world(rng);
			await w.steps();
			await w.flushAll();
			expect(w.maxInFlight()).toBeLessThanOrEqual(1);
			for (let i = 1; i < w.db.stamps.length; i++)
				expect(w.db.stamps[i]).toBeGreaterThan(w.db.stamps[i - 1]);
			await w.dispose();
		});
	});

	it("P6: a clean flush writes nothing, two flushes write at most once, and nothing is written after dispose", async () => {
		await forAll(6, async (rng) => {
			const w = world(rng);
			await w.steps();
			await w.flushAll();
			const clean = w.writes.calls.length;
			await w.flushAll();
			expect(w.writes.calls.length).toBe(clean);

			w.ops.read();
			const moved = w.writes.calls.length;
			await Promise.all([w.flushAll(), w.flushAll()]);
			expect(w.writes.calls.length - clean).toBeLessThanOrEqual(1);
			expect(w.writes.calls.length).toBe(moved);

			await w.dispose();
			const disposed = w.writes.calls.length;
			for (const name of ["read", "drag", "navigate", "rsvp", "rsvpWord", "voice", "spoken"])
				await w.step(name);
			expect(w.writes.calls.length).toBe(disposed);
		});
	});

	it("P7: browsing, the DB holds the anchor after the flush, whatever the view shows", async () => {
		await forAll(7, async (rng) => {
			const w = world(rng);
			await w.steps();
			if (w.owner() === "rsvp") w.handles.rsvp.at(-1)?.exit();
			if (w.owner() === "voice") w.handles.voice.at(-1)?.stop();
			w.c.jump((w.c.kept().word + rng.int(3000, 40_000)) % WORDS);
			await w.step(rng.pick(["skim", "wait", "relayout", "settle", "jump"]));
			const anchor = w.c.browseAnchor();
			expect(anchor).not.toBeNull();
			await w.flushAll();
			expect(w.db.word).toBe(anchor?.word);
			await w.dispose();
		});
	});

	const externalState = (rng: Rng): ExternalPositionState => {
		const own = new Set<number>();
		for (let i = rng.int(0, 3); i > 0; i--) own.add(rng.int(900, 1100));
		return {
			seenRev: 1000,
			isOwnRevision: (rev) => own.has(rev),
			ourWord: rng.next() < 0.1 ? null : rng.int(0, 10),
			hasLocalMove: rng.next() < 0.3,
			isRsvpPlaying: rng.next() < 0.2,
			isReadAloudPlaying: rng.next() < 0.2,
			isSkippedForPlaybackSave: rng.next() < 0.2,
		};
	};
	const externalRow = (rng: Rng) =>
		rng.next() < 0.1 ? null : { wordPosition: rng.int(0, 10), updatedAt: rng.int(900, 1100) };

	it("P8: a row is adopted only when it is newer, not ours, elsewhere, and the reader has nothing newer", async () => {
		await forAll(8, (rng) => {
			const state = externalState(rng);
			const row = externalRow(rng);
			const decision = decideExternalPosition(row, state);
			const newer = row !== null && row.updatedAt > state.seenRev;
			const ours =
				row !== null && (state.isOwnRevision(row.updatedAt) || row.wordPosition === state.ourWord);
			const readerNewer =
				state.hasLocalMove ||
				state.isRsvpPlaying ||
				state.isReadAloudPlaying ||
				state.isSkippedForPlaybackSave;
			expect(decision === "ignore").toBe(!newer);
			expect(decision === "advance").toBe(newer && ours);
			expect(decision === "keep").toBe(newer && !ours && readerNewer);
			expect(decision === "adopt").toBe(newer && !ours && !readerNewer);
			const later = row && { ...row, updatedAt: row.updatedAt + 10_000 };
			if (newer && !ours && later && !state.isOwnRevision(later.updatedAt))
				expect(decideExternalPosition(later, state)).toBe(decision);
		});
	});

	it("P9: this device's own echo is never adopted", async () => {
		await forAll(9, (rng) => {
			const state = externalState(rng);
			const row = { wordPosition: rng.int(0, 10), updatedAt: rng.int(900, 1100) };
			const echo = { ...state, isOwnRevision: (rev: number) => rev === row.updatedAt };
			expect(["ignore", "advance"]).toContain(decideExternalPosition(row, echo));
		});
	});

	it("P10: a stale outcome is reported at most once", async () => {
		await forAll(10, async (rng) => {
			const w = world(rng, ["written", "failed", "stale"]);
			for (let i = rng.int(5, 40); i > 0; i--) {
				const reported = w.staleCalls();
				const stale = w.staleOutcomes();
				await w.step();
				expect(w.staleCalls() - reported).toBeLessThanOrEqual(w.staleOutcomes() - stale);
			}
			expect(w.staleCalls()).toBeLessThanOrEqual(w.staleOutcomes());
			await w.dispose();
		});
	});

	it("P11: a row adopted into the writer never moves the reader", async () => {
		await forAll(11, async (rng) => {
			const clock = fakeClock();
			const { writer } = testWriter({ persistedWord: START, now: clock.now });
			const c = createPositionController({ word: START, wordCount: WORDS, writer, now: clock.now });
			const { view, state } = fakeView();
			c.attach(view);
			for (let i = rng.int(5, 30); i > 0; i--) {
				if (rng.next() < 0.5) {
					const before = { word: c.word(), kept: c.kept(), anchor: c.browseAnchor() };
					writer.adopt(rng.int(0, WORDS - 1), 1000 + rng.int(1, 1e6));
					expect({ word: c.word(), kept: c.kept(), anchor: c.browseAnchor() }).toEqual(before);
				} else {
					clock.advance(45_000);
					c.wheel();
					state.scrollTop = (c.kept().word + rng.int(-300, 300)) * state.lineHeight;
					c.scroll();
					c.scrollEnd(state.scrollTop);
				}
			}
			const done = c.dispose();
			await settleLeftovers();
			await done;
		});
	});
});

/** One gesture's input against a bare intent; returns every verdict it gave. */
function gesture(rng: Rng) {
	const clock = fakeClock();
	const intent = createIntent(clock.now);
	const verdicts: ScrollVerdict[] = [];
	let top = 1000;
	const move = () => {
		top += rng.int(-200, 200) || 1;
		intent.scroll();
	};
	const end = () => verdicts.push(intent.scrollEnd(top));
	const release = () => verdicts.push(intent.release());
	const wait = (hi: number) => clock.advance(rng.int(0, hi));
	return { clock, intent, verdicts, move, end, release, wait, top: () => top };
}

const userCount = (verdicts: ScrollVerdict[]) => verdicts.filter((v) => v === "user").length;

/** A touch or wheel gesture that moves and comes to rest, held under MAX_IDLE_LIVE_MS. */
function userGesture(g: ReturnType<typeof gesture>, rng: Rng) {
	if (rng.next() < 0.3) {
		g.intent.wheel();
		for (let i = rng.int(1, 6); i > 0; i--) {
			g.wait(100);
			if (rng.next() < 0.3) g.intent.wheel();
			g.move();
		}
		g.end();
		return;
	}
	g.intent.press();
	for (let i = rng.int(1, 6); i > 0; i--) {
		g.wait(150);
		g.move();
		if (rng.next() < 0.3) g.end();
	}
	g.release();
	if (rng.next() < 0.3 && g.verdicts.at(-1) !== "user") {
		g.move();
		g.intent.press();
		g.release();
	}
	if (g.verdicts.at(-1) === "user") return;
	for (let i = rng.int(1, 5); i > 0; i--) {
		g.wait(100);
		g.move();
	}
	g.end();
}

describe("§17 properties W: the intent window", () => {
	it("W1: with no input, no scroll is the user's", async () => {
		await forAll(101, (rng) => {
			const g = gesture(rng);
			for (let i = rng.int(1, 30); i > 0; i--) {
				g.wait(3000);
				const pick = rng.int(0, 2);
				if (pick === 0) g.move();
				else if (pick === 1) g.end();
				else g.release();
			}
			expect(userCount(g.verdicts)).toBe(0);
		});
	});

	it("W2: the reader's own aims and re-aims, with no input, are never the user's", async () => {
		await forAll(102, (rng) => {
			const g = gesture(rng);
			for (let i = rng.int(1, 20); i > 0; i--) {
				g.move();
				if (rng.next() < 0.5) g.intent.aim(g.top());
				else g.intent.reaim(g.top());
				g.move();
				g.end();
				g.wait(2000);
			}
			expect(userCount(g.verdicts)).toBe(0);
		});
	});

	it("W3: a gesture that moves is exactly one user scroll, at its rest", async () => {
		await forAll(103, (rng) => {
			const g = gesture(rng);
			userGesture(g, rng);
			expect(userCount(g.verdicts)).toBe(1);
			expect(g.verdicts.at(-1)).toBe("user");
			expect(g.intent.inGesture()).toBe(false);
		});
	});

	it("W4: an end under the finger with a tail, or a release that never comes, still saves exactly once", async () => {
		await forAll(104, (rng) => {
			const g = gesture(rng);
			g.intent.press();
			g.move();
			g.end();
			if (rng.next() < 0.5) {
				g.move();
				g.release();
				for (let i = rng.int(0, 4); i > 0; i--) g.move();
				g.end();
			} else {
				g.clock.advance(MAX_IDLE_LIVE_MS + rng.int(0, 5000));
				g.intent.wheel();
				g.move();
				g.end();
			}
			expect(userCount(g.verdicts)).toBe(1);
			expect(g.verdicts.at(-1)).toBe("user");
		});
	});

	it("W5: a jump under the finger is not the user's; the drag that goes on is, once", async () => {
		await forAll(105, (rng) => {
			const g = gesture(rng);
			g.intent.press();
			g.move();
			g.intent.aim(g.top() + 5000);
			const jumped = g.top() + 5000;
			g.intent.scroll();
			expect(g.intent.scrollEnd(jumped)).toBe("aimed");
			for (let i = rng.int(1, 4); i > 0; i--) g.move();
			g.release();
			if (g.verdicts.at(-1) !== "user") {
				g.move();
				g.end();
			}
			expect(userCount(g.verdicts)).toBe(1);
		});
	});

	it("W6: attaching at the saved word, at any size, commits nothing", async () => {
		await forAll(106, async (rng) => {
			const clock = fakeClock();
			const word = rng.int(0, WORDS - 1);
			const { writer, writes } = testWriter({ persistedWord: word, now: clock.now });
			const c = createPositionController({ word, wordCount: WORDS, writer, now: clock.now });
			const emitted: number[] = [];
			c.subscribe((w) => emitted.push(w));
			const { view, state } = fakeView(rng.int(10, 40));
			c.attach(view);
			c.scroll();
			c.scrollEnd(state.scrollTop);
			for (let i = rng.int(0, 3); i > 0; i--) {
				state.lineHeight = rng.int(10, 40);
				c.relayout();
				c.scroll();
				c.scrollEnd(state.scrollTop);
			}
			await drain();
			expect(emitted).toEqual([]);
			expect(writes.calls).toHaveLength(0);
			await c.dispose();
		});
	});

	it("W7: wheel or key input with no scroll inside the armed quiet claims no later scroll", async () => {
		await forAll(107, (rng) => {
			const g = gesture(rng);
			if (rng.next() < 0.5) g.intent.wheel();
			else g.intent.key();
			g.clock.advance(ARMED_QUIET_MS + 1 + rng.int(0, 5000));
			g.move();
			g.end();
			expect(userCount(g.verdicts)).toBe(0);
			expect(g.intent.inGesture()).toBe(false);
		});
	});

	it("W8: the reader's own aim before a gesture changes none of the gesture's verdicts", async () => {
		await forAll(108, (rng) => {
			const seed = rng.int(0, 2 ** 31);
			const plain = gesture(mulberry32(seed));
			userGesture(plain, mulberry32(seed + 1));
			const aimed = gesture(mulberry32(seed));
			const target = rng.int(0, 1e5);
			aimed.intent.aim(target);
			aimed.intent.scroll();
			expect(aimed.intent.scrollEnd(target)).toBe("aimed");
			userGesture(aimed, mulberry32(seed + 1));
			expect(aimed.verdicts).toEqual(plain.verdicts);
		});
	});

	it("W9: every window ends once the input does", async () => {
		await forAll(109, (rng) => {
			const g = gesture(rng);
			let presses = 0;
			for (let i = rng.int(1, 40); i > 0; i--) {
				g.wait(1500);
				const pick = rng.int(0, 5);
				if (pick === 0) {
					g.intent.press();
					presses++;
				} else if (pick === 1 && presses > 0) {
					g.release();
					presses--;
				} else if (pick === 2) g.intent.wheel();
				else if (pick === 3) g.move();
				else g.end();
			}
			for (; presses > 0; presses--) g.release();
			g.clock.advance(ARMED_QUIET_MS + 1);
			g.end();
			expect(g.intent.inGesture()).toBe(false);
		});
	});
});
