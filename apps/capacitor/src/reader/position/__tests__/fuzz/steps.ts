import type { Rng } from "./rng";
import { weighted } from "./rng";

export type Kind = "scroll" | "pages";
export type Book = {
	kind: Kind;
	words: number;
	start: number;
	perLine: number;
	lineHeight: number;
	pageWords: number;
};
/** One drawn step: its raw numbers are kept, so a step replays the same wherever shrinking moves it. */
export type Step = { op: Op; a: number; b: number };

const SCROLL_OPS = {
	press: 6,
	drag: 10,
	release: 6,
	wheel: 6,
	key: 3,
	nudge: 3,
	keyAtEnd: 2,
	foreign: 4,
	keyboard: 2,
	relayout: 2,
	longHold: 1,
	tap: 2,
	wait: 12,
	navigate: 3,
	jump: 3,
	back: 2,
	readHere: 2,
	rsvpEnter: 2,
	rsvpTick: 3,
	rsvpToggle: 2,
	rsvpExit: 2,
	voiceStart: 2,
	voiceSpoken: 4,
	voicePause: 2,
	voiceResume: 2,
	voiceSkip: 1,
	voiceStop: 1,
	pull: 3,
	skipped: 2,
	device: 2,
	land: 8,
	toastClick: 2,
	leave: 1,
	remount: 2,
	flush: 1,
} as const;
const PAGE_OPS = {
	turn: 12,
	jumpAside: 2,
	relayout: 3,
	wait: 10,
	navigate: 3,
	jump: 3,
	back: 2,
	readHere: 2,
	rsvpEnter: 2,
	rsvpTick: 3,
	rsvpToggle: 2,
	rsvpExit: 2,
	voiceStart: 2,
	voiceSpoken: 4,
	voicePause: 2,
	voiceResume: 2,
	voiceSkip: 1,
	voiceStop: 1,
	pull: 4,
	skipped: 2,
	device: 3,
	land: 8,
	toastClick: 2,
	leave: 1,
	remount: 2,
	flush: 1,
} as const;
export type Op = keyof typeof SCROLL_OPS | keyof typeof PAGE_OPS;

/** Rare interleavings, drawn as a whole so they turn up at all. */
const MACROS: Record<Kind, ((rng: Rng) => Step[])[]> = {
	scroll: [
		// A pull while a user scroll has not settled: mid-drag, or in its tail.
		(rng) => [
			s("press"),
			s("drag", rng),
			s("pull", rng),
			s("release"),
			s("wait", rng, 60),
			s("pull", rng),
		],
		// A move, and another while its write is in flight, kept over a row a pull skipped (N10w).
		(rng) => [
			s("navigate", rng),
			s("navigate", rng),
			s("skipped", rng, rng.int(500, 999)),
			s("land"),
		],
		// Leaving mid-drag.
		(rng) => [s("press"), s("drag", rng), s("leave"), s("remount")],
		// The keyboard at the end of the book, a far foreign scroll before its relayout.
		(rng) => [
			s("navigate", rng, 999),
			s("wait", rng, 400),
			s("keyboard", rng),
			s("foreign", rng),
			s("wait", rng),
		],
		// A resize during a jump's own scroll.
		(rng) => [s("jump", rng), s("keyboard", rng), s("foreign", rng), s("wait", rng, 400)],
		// The voice reading on during a foreign scroll.
		(rng) => [
			s("voiceStart"),
			s("foreign", rng),
			s("voiceSpoken", rng),
			s("foreign", rng),
			s("voiceSpoken", rng),
		],
		// A move and straight back inside the tail.
		(rng) => [
			s("press"),
			s("drag", rng),
			s("release"),
			s("wait", rng, 20),
			s("press"),
			s("drag", rng),
			s("release"),
		],
		// A 1 px wheel at the end of the book.
		(rng) => [
			s("navigate", rng, 999),
			s("wait", rng, 400),
			s("nudge", rng),
			s("wait", rng),
			s("keyAtEnd", rng),
		],
	],
	pages: [
		// A pull, a device or a relayout while the turned page slides in.
		(rng) => [s("turn", rng, undefined, 700), s("pull", rng), s("wait", rng)],
		// A page with no word of its own (Go to page): a position from elsewhere, then Read here or Back.
		(rng) => [s("jumpAside", rng), s("pull", rng), s(rng.next() < 0.5 ? "readHere" : "back")],
		(rng) => [s("jumpAside", rng), s("device", rng), s("turn", rng), s("readHere")],
		(rng) => [s("turn", rng, undefined, 700), s("device", rng), s("wait", rng)],
		(rng) => [s("turn", rng, undefined, 700), s("relayout", rng), s("pull", rng)],
		(rng) => [s("turn", rng), s("turn", rng), s("skipped", rng, rng.int(500, 999)), s("land")],
		// RSVP paused, a pull and its Undo.
		(rng) => [s("rsvpEnter"), s("rsvpToggle"), s("pull", rng), s("toastClick")],
		// The voice paused, Go there, then Back.
		(rng) => [
			s("voiceStart"),
			s("voicePause"),
			s("device", rng),
			s("voiceResume"),
			s("voicePause"),
			s("toastClick"),
			s("back"),
		],
	],
};

function s(op: Op, rng?: Rng, a?: number, b?: number): Step {
	return { op, a: a ?? rng?.int(0, 999) ?? 0, b: b ?? rng?.int(0, 999) ?? 0 };
}

export function drawBook(rng: Rng, kind: Kind): Book {
	return {
		kind,
		words: rng.int(800, 5000),
		start: rng.int(0, 600),
		perLine: rng.int(1, 3),
		lineHeight: rng.int(14, 30),
		pageWords: rng.int(120, 400),
	};
}

export function drawSteps(rng: Rng, kind: Kind, count: number): Step[] {
	const ops = kind === "scroll" ? SCROLL_OPS : PAGE_OPS;
	const steps: Step[] = [];
	while (steps.length < count) {
		if (rng.next() < 0.12) steps.push(...rng.pick(MACROS[kind])(rng));
		else steps.push(s(weighted(rng, ops as Record<Op, number>), rng));
	}
	return steps;
}

export const simplerStep = (step: Step): Step | null =>
	step.a === 0 && step.b === 0 ? null : { ...step, a: 0, b: 0 };
