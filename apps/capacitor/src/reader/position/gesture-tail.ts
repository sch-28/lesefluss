import { publishSettle } from "../../test-hooks/reader";
import type { createChannel } from "./channel";
import type { Schedule } from "./save-writer";
import { createSettleTail } from "./settle-tail";
import type { Intent, KeptWord, ScrollVerdict } from "./types";

type SettleView = (verdict: ScrollVerdict, scrolled?: boolean, turnedTo?: KeptWord) => void;

/**
 * The view's input on its way to a settle: a user scroll's end waits out its tail, and input that
 * builds on the position settles a pending end first. `isViewIgnored`: the view's scrolls are not
 * the reader's (auto-scroll moves it); `beforeInput`: what the reader's own input ends first.
 */
export function createGestureTail(
	intent: Intent,
	schedule: Schedule | undefined,
	settleView: SettleView,
	gestureEnds: ReturnType<typeof createChannel<[flushed: boolean]>>,
	deps: { isViewIgnored: () => boolean; beforeInput: () => void },
) {
	const settled = (verdict: ScrollVerdict, scrolled = true, turnedTo?: KeptWord, ends = true) => {
		if (import.meta.env.DEV) publishSettle();
		settleView(verdict, scrolled, turnedTo);
		if (ends && !inGesture()) gestureEnds.emit(false);
	};
	const tail = createSettleTail(schedule, (scrolled, to) => settled("user", scrolled, to));
	const inGesture = () => intent.inGesture() || tail.isScrolling();
	const settle = (verdict: ScrollVerdict, scrolled = true) => {
		if (verdict === "user" && scrolled && !intent.inGesture() && tail.start()) return;
		settled(verdict, scrolled);
	};
	/** Settles a pending end now, so what comes next starts from it. `gestureGoesOn`: a turn while the last one slides in goes on with it, so a row waiting for its end is decided against this turn. */
	const applyTail = (gestureGoesOn = false) => {
		const pending = tail.take();
		if (pending) settled("user", pending.scrolled, pending.to, !gestureGoesOn);
	};
	const afterTail = (input: () => void) => () => {
		deps.beforeInput();
		applyTail();
		input();
	};
	/** A move replaces a pending settle; once it is made, the gesture that settle would have closed is over. */
	let tailDropped = false;
	return {
		tail,
		settled,
		inGesture,
		settle,
		applyTail,
		afterTail,
		dropTail() {
			tailDropped = tail.take() !== null || tailDropped;
		},
		endDroppedTail() {
			const ends = tailDropped && !inGesture();
			tailDropped = false;
			if (ends) gestureEnds.emit(false);
		},
		/** A leave, a flush or a view swap mid-scroll: the scroll so far is the user's (part 2 §12.2). A resting finger moved nothing. */
		settleOpenScroll(took = intent.takeOpenScroll()) {
			const pending = tail.take();
			if (pending || took) settleView("user", pending?.scrolled ?? true, pending?.to);
			gestureEnds.emit(true);
		},
		scroll() {
			if (deps.isViewIgnored()) return;
			if (tail.take()) intent.resume();
			else intent.scroll();
		},
		scrollEnd(top: number) {
			if (!deps.isViewIgnored()) settle(intent.scrollEnd(top));
		},
	};
}
