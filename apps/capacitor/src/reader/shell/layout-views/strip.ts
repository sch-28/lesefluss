import { stripBrowsePace } from "../../../pages/reader/browse-detector";
import { insetPerJump } from "../../layouts/jump-target";
import type { StripPlace } from "../../pages/strip-geometry";
import type { HeldStrip } from "../../pages/strip-hold";
import type { KeptWord, PositionController, PositionView } from "../../position/types";
import { barCues } from "../bar-cues";
import { stripInset } from "../browse-strip-inset";
import { viewMoves } from "../view-moves";
import { type PagePositions, type PagesViewOptions, shownPage } from "./page-positions";
import { pagesApi } from "./pages-api";
import { stripPlaces } from "./strip-places";
import { stripResume } from "./strip-resume";
import { watchStripScrolls } from "./strip-scrolls";
import { spotTop } from "./strip-spot";
import { stripWordAim } from "./strip-word-aim";

/** Between the browse row and the line a jump lands on. */
export const LINE_GAP_PX = 12;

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
			const aim = aimOf(kept);
			const inset = insetOf(kept);
			// A line lands clear of the browse row; a page's top meets it.
			const y = strip.yOf(aim) - inset - (inset && aim.fraction > 0 ? LINE_GAP_PX : 0);
			const top = strip.aim(y - kept.offsetPx * strip.zoomLevel());
			show(placeOf(kept.word).page, kept.word);
			return top;
		},
		height: () => strip?.viewport.clientHeight ?? 1,
		browsePace: stripBrowsePace(screensBetween),
	};

	/** Browses the place the strip shows, which stays as it is. */
	const browseHere = (on: HeldStrip) => {
		const { page, word } = topOf(on);
		turned = null;
		if (word !== null) controller.jump(word, true, offsetAt(on, word));
		else if (!controller.jumpAside()) return false;
		show(page, word);
		return true;
	};

	// Done after drawing in Scroll stays where the user drew; away from the place it browses there (C12b).
	const browseWhereDrawn = (on: HeldStrip, held: StripPlace) => {
		if (strip !== on || controller.playback() !== null) return false;
		const { page, word } = topOf(on);
		if (page === held.page && word === wordAt(held)) return false;
		return browseHere(on);
	};

	let unmount: (() => void) | null = null;
	const mount = (handle: HeldStrip) => {
		unmount?.();
		strip = handle;
		const stopScrolls = watchStripScrolls(handle, moves.sink, {
			scrolled() {
				turned = null;
				showTop(false);
			},
			ended() {
				showTop(true);
				keepLocal();
			},
			dropped: () => controller.dropScroll(),
		});
		const detach = controller.attach(view);
		const stopStay = handle.onHold({ stay: (held) => browseWhereDrawn(handle, held) });
		const done = () => {
			if (unmount !== done) return;
			unmount = null;
			detach();
			stopStay();
			stopScrolls();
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
	const jumpToSpot = (on: HeldStrip, place: StripPlace) => {
		const top = spotTop(on, place, stripInset(controller)(), place.page === current);
		if (top === on.top()) return true;
		if (top === null || controller.playback() !== null) return false;
		turned = null;
		on.aim(top);
		browseHere(on);
		cues.cue("hide");
		return true;
	};
	const jumpTo = (index: number, spot?: number) => {
		const to = clamp(index);
		if (strip && spot !== undefined) {
			if (jumpToSpot(strip, { page: to, fraction: spot })) return;
		} else if (to === current) return;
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
