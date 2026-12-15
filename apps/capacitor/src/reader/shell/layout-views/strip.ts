import { stripBrowsePace } from "../../../pages/reader/browse-detector";
import { insetPerJump } from "../../layouts/jump-target";
import { watchScrollPresses } from "../../layouts/scroll-presses";
import { type HeldStrip, stillWhileHeld } from "../../pages/strip-hold";
import type { KeptWord, PositionController, PositionView } from "../../position/types";
import { barCues } from "../bar-cues";
import { stripInset } from "../browse-strip-inset";
import { viewMoves } from "../view-moves";
import { type PagePositions, type PagesViewOptions, shownPage } from "./page-positions";
import { pagesApi } from "./pages-api";
import { stripPlaces } from "./strip-places";
import { stripResume } from "./strip-resume";
import { stripWordAim } from "./strip-word-aim";
import { stripZoomInput } from "./strip-zoom-input";

export type StripView = ReturnType<typeof attachStripView>;

/**
 * The strip's side of the controller: the top's place is its page's word at the fraction scrolled (a page
 * book's page * 1000 + permille, part 3 §17 C9x), at the end
 * the last page. At rest it settles, faster than reading it browses (C9x); a zoom's pan is no move.
 */
export function attachStripView(
	controller: PositionController,
	positions: PagePositions,
	{ onShow, wordTops, ...keeping }: Omit<PagesViewOptions, "pastEnd">,
) {
	const last = positions.pageCount - 1;
	const clamp = (index: number) => Math.min(last, Math.max(0, index));
	const moves = viewMoves(controller);
	const insetOf = insetPerJump(stripInset(controller));
	let strip: HeldStrip | null = null;
	// A turn saves the page turned to, even where the scroll cannot bring that page to the top.
	let turned: { page: number; top: number } | null = null;
	const local = stripResume(controller, positions, () => current, keeping);
	let current =
		local.pageFor(controller.kept().word) ?? clamp(positions.pageOf(controller.kept().word));
	const show = (page: number, word: number | null) => {
		current = page;
		onShow(shownPage(positions, page, word, controller.kept().word));
	};
	show(current, controller.kept().word);

	const { placeOf, wordAt } = stripPlaces(positions);
	// In px at fit, so a place kept while zoomed lands at the same spot back at fit (C10g).
	const offsetAt = (on: HeldStrip, word: number) =>
		(on.yOf(placeOf(word)) - on.top()) / on.zoomLevel();
	// At fit, so a zoomed strip's pace counts the screens it crossed at fit (C10g).
	const screensBetween = (from: number, to: number) => {
		if (!strip) return Math.abs(placeOf(to).page - placeOf(from).page);
		const px = Math.abs(strip.yOf(placeOf(to)) - strip.yOf(placeOf(from))) / strip.zoomLevel();
		return px / Math.max(1, strip.viewport.clientHeight);
	};
	const aimOf = stripWordAim(placeOf, wordTops, () => strip && moves.sink.relayout());
	const pageTop = (page: number) => ({ page, word: wordAt({ page, fraction: 0 }) });
	// An unlinked page at the top holds no word: the top's page shows, the kept word stays.
	const topOf = (on: HeldStrip): { page: number; word: number | null } => {
		const top = on.top();
		const atEnd = on.pagesMaxTop() > 0 && top >= on.pagesMaxTop() - 1;
		const place = on.placeAtTop();
		if (turned && Math.abs(top - turned.top) < 1) return pageTop(turned.page);
		if (atEnd && place.page < last) return pageTop(last);
		return { page: place.page, word: wordAt(place) };
	};
	const sampleOf = (on: HeldStrip): KeptWord | null => {
		const { word } = topOf(on);
		return word === null ? null : { word, offsetPx: offsetAt(on, word) };
	};
	const showTop = (always: boolean) => {
		if (!strip) return;
		const { page, word } = topOf(strip);
		if (always || page !== current) show(page, word);
	};
	const keepLocal = () => strip && local.rested(topOf(strip).word);
	const view: PositionView = {
		sample: () => (strip ? sampleOf(strip) : null),
		offsetOf: (word) => (strip ? offsetAt(strip, word) : null),
		seek(kept) {
			if (!strip) return null;
			const page = local.pageFor(kept.word);
			if (page !== null) {
				turned = { page, top: strip.aim(strip.yOf({ page, fraction: 0 })) };
				show(page, null);
				return turned.top;
			}
			const y = strip.yOf(aimOf(kept)) - insetOf(kept);
			const top = strip.aim(y - kept.offsetPx * strip.zoomLevel());
			show(placeOf(kept.word).page, kept.word);
			return top;
		},
		height: () => strip?.viewport.clientHeight ?? 1,
		browsePace: stripBrowsePace(screensBetween),
	};

	let unmount: (() => void) | null = null;
	const mount = (handle: HeldStrip) => {
		unmount?.();
		strip = handle;
		const { viewport } = handle;
		const { sink } = moves;
		let moving = false;
		let restedTop: number | null = null;
		const zoomInput = stripZoomInput(viewport, stillWhileHeld(handle, sink));
		const onScroll = () => {
			if (handle.isHeld() || zoomInput.isPan()) return;
			if (handle.isOwnScroll()) {
				restedTop = null;
				return;
			}
			handle.clearOwn();
			if (viewport.scrollTop === restedTop) return;
			restedTop = null;
			turned = null;
			moving = true;
			sink.scroll();
			presses.scrolled();
			showTop(false);
		};
		const onScrollEnd = () => {
			if (handle.isHeld()) return;
			// A size landing during the user's scroll ends on the strip's own top; the user's scroll still settles.
			const own = handle.isOwnScroll() && !moving;
			presses.scrollEnded(own);
			if (!moving && zoomInput.endsPan()) return;
			handle.clearOwn();
			restedTop = own ? null : viewport.scrollTop;
			if (own) return void sink.rested();
			moving = false;
			sink.scrollEnd(viewport.scrollTop);
			showTop(true);
			keepLocal();
		};
		const presses = watchScrollPresses(viewport, {
			press: () => sink.press(),
			release: () => sink.release(),
			isScrolling: () => moving,
			endScroll: onScrollEnd,
		});
		viewport.addEventListener("scroll", onScroll, { passive: true });
		viewport.addEventListener("scrollend", onScrollEnd);
		const detach = controller.attach(view);
		const done = () => {
			if (unmount !== done) return;
			unmount = null;
			detach();
			presses.destroy();
			viewport.removeEventListener("scroll", onScroll);
			viewport.removeEventListener("scrollend", onScrollEnd);
			zoomInput.destroy();
			strip = null;
		};
		unmount = done;
		return done;
	};

	const cues = barCues();
	const turnTo = (index: number) => {
		if (!strip) return;
		const to = clamp(index);
		const top = strip.yOf({ page: to, fraction: 0 });
		turned = { page: to, top: strip.aim(top) };
		showTop(true);
		keepLocal();
		cues.cue("hide");
		moves.sink.turn();
		// A turn far enough to browse (Home, End) shows the browse row: the page lands below it, as a jump does.
		const inset = stripInset(controller)();
		if (inset && strip) turned = { page: to, top: strip.aim(top - inset) };
	};
	const jumpTo = (index: number) => {
		const to = clamp(index);
		if (to === current) return;
		const start = positions.startOf(to);
		if (start !== null) return controller.jump(start);
		// An unlinked page has no word to browse to: it browses with the kept word, as Pages does.
		if (!strip || !controller.jumpAside()) return turnTo(to);
		turned = { page: to, top: strip.aim(strip.yOf({ page: to, fraction: 0 })) };
		show(to, null);
		cues.cue("hide");
	};
	return {
		api: pagesApi(controller, positions, jumpTo, () => view.sample()?.word ?? controller.word()),
		turnTo,
		jumpTo,
		/** One screen on or back, the way Page Down scrolls; the scroll and its end arrive like the user's. */
		step(by: 1 | -1) {
			if (strip?.isHeld() === false) moves.sink.key();
			strip?.screen(by);
		},
		cue: cues.cue,
		onBarCue: cues.onBarCue,
		mount,
		refit: () => moves.sink.relayout(),
		detach: () => {
			local.stop();
			unmount?.();
		},
	};
}
