// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { mulberry32, shrink } from "./fuzz/rng";
import { type Book, drawBook, drawSteps, type Kind, type Step, simplerStep } from "./fuzz/steps";
import { runWorld } from "./fuzz/world";

vi.mock("../../../components/toast", () => import("./fuzz/toast-mock"));

/**
 * LESE-314: random sessions over the real position stack, checked against a small model of what
 * the reader last chose. A failure prints its seed and the shortest sequence that still fails;
 * `POSITION_FUZZ_SEED=<seed>` replays it, `POSITION_FUZZ_MS=<ms>` runs fresh seeds for longer.
 */
// After the Fibonacci seeds, seeds that once caught a defect the rest only reach by chance (N10u),
// in the reader or in this harness (LESE-323: the fake view lacked scroll-layout's offsetInView).
const FIXED_SEEDS = [
	1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233, 377, 610, 987, 1597, 910016900, 988874866,
];
const FRESH_MS = Number(process.env.POSITION_FUZZ_MS ?? 40_000);
const REPLAY = process.env.POSITION_FUZZ_SEED;
const STEPS = 60;
const SHRINK_MS = 15_000;

const COVERAGE_SEEDS = 400;
const REACHED = [
	...[
		"adopted",
		"browse",
		"foreign-scroll",
		"jump",
		"read-aloud",
		"rsvp",
		"settle",
		"word-tap",
	].map((s) => `move ${s}`),
	"toast Go there",
	"toast Undo",
	"stale save",
	"skipped row",
	"skipped row, write in flight",
];

const kindOf = (seed: number): Kind => (seed % 3 === 0 ? "pages" : "scroll");

function session(seed: number): { book: Book; steps: Step[] } {
	const rng = mulberry32(seed);
	const kind = kindOf(seed);
	return { book: drawBook(rng, kind), steps: drawSteps(rng, kind, STEPS) };
}

async function failureOf(seed: number, seen?: Map<string, number>): Promise<string | null> {
	const { book, steps } = session(seed);
	const failure = await runWorld(book, steps, undefined, seen);
	if (failure === null) return null;
	const shrunk = await shrink(
		steps,
		(candidate) => runWorld(book, candidate),
		simplerStep,
		SHRINK_MS,
	);
	if (process.env.POSITION_FUZZ_TRACE) await runWorld(book, shrunk.steps, console.log);
	const listed = shrunk.steps.map((s) => `  ${s.op} ${s.a} ${s.b}`).join("\n");
	return [
		`seed ${seed} (${book.kind}, ${JSON.stringify(book)})`,
		`${shrunk.message}`,
		`shortest sequence, ${shrunk.steps.length} of ${steps.length} steps (${shrunk.tries} tries):`,
		listed,
	].join("\n");
}

describe("the reading position under random sessions", () => {
	if (REPLAY !== undefined) {
		it(`replays seed ${REPLAY}`, async () => {
			expect(await failureOf(Number(REPLAY))).toBeNull();
		}, 120_000);
		return;
	}

	it.each(FIXED_SEEDS)("holds for seed %i", async (seed) => {
		expect(await failureOf(seed)).toBeNull();
	});

	it("holds for LESE-324's sequence: the keyboard and a relayout move the tapped word to the top, then a 3 px foreign scroll", async () => {
		const steps: Step[] = [
			{ op: "tap", a: 278, b: 387 },
			{ op: "keyboard", a: 0, b: 0 },
			{ op: "relayout", a: 0, b: 0 },
			{ op: "wait", a: 600, b: 0 },
			{ op: "foreign", a: 501, b: 0 },
		];
		expect(await runWorld(session(988874866).book, steps)).toBeNull();
	});

	// The invariants only mean something where the sessions reach the moves and offers they guard.
	it("reaches every kind of move, offer and stale save", async () => {
		const seen = new Map<string, number>();
		for (let seed = 1; seed <= COVERAGE_SEEDS; seed++)
			expect(await failureOf(seed, seen)).toBeNull();
		for (const what of REACHED) expect(seen.get(what) ?? 0, what).toBeGreaterThan(0);
	});

	it(
		"holds for fresh seeds within the time box",
		async () => {
			const until = Date.now() + FRESH_MS;
			const base = Date.now() % 1_000_000_007;
			let runs = 0;
			while (Date.now() < until) {
				const seed = (base + runs * 7919) % 2_147_483_647;
				runs++;
				const failure = await failureOf(seed);
				expect(failure, `after ${runs} sessions`).toBeNull();
			}
			expect(runs).toBeGreaterThan(0);
		},
		FRESH_MS + SHRINK_MS + 30_000,
	);
});
