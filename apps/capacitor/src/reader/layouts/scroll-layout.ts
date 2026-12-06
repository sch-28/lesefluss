import type { BookRenderer } from "../book-renderer";
import { sectionOfWord } from "../model/book-model";
import type { KeptWord } from "../position/controller";
import { type YieldToBrowser, yieldToBrowser } from "./idle";
import { insetPerJump, openingAbove } from "./jump-target";
import {
	claimRoot,
	lineRectOf,
	type MountedSection,
	type NavigationSink,
	type ReaderLayout,
	rectsInSections,
	sectionHolding,
	sectionsEmitter,
} from "./layout";
import { watchScrollPresses } from "./scroll-presses";
import { createSpacers } from "./scroll-spacers";
import { FILL_VIEWPORTS, trackScrollSpeed } from "./scroll-speed";
import { sampleAt, wordsBetween } from "./scroll-words";

export const MAX_MOUNTED_SECTIONS = 8;

export type ScrollLayoutOptions = {
	/** At least 3: the section on screen and one each side. */
	maxMounted?: number;
	yieldToBrowser?: YieldToBrowser;
	/** Px a jump lands below the view's top, for chrome lying over it; the kept word stays the jump's. */
	jumpInsetPx?: () => number;
};

export type ScrollLayout = ReaderLayout & {
	sample(top?: number): KeptWord | null;
	mountedSections(): number[];
	/** Resolves once no section is being built or placed. */
	settled(): Promise<void>;
};

type Side = "above" | "below";

/**
 * Real DOM per section, no virtualization. Below the screen sections come and go at any time;
 * above it they mount only at idle (no finger down, no scroll running), with scrollTop compensated
 * in the same task, so text on screen never moves. A running scroll drops them into spacers.
 */
export function createScrollLayout(
	renderer: BookRenderer,
	options: ScrollLayoutOptions = {},
): ScrollLayout {
	const maxMounted = Math.max(3, options.maxMounted ?? MAX_MOUNTED_SECTIONS);
	const yieldNow = options.yieldToBrowser ?? yieldToBrowser;
	const insetOf = insetPerJump(options.jumpInsetPx);
	const { model, root: flow } = renderer;
	const doc = flow.ownerDocument;
	let mounted: MountedSection[] = [];
	const sections = sectionsEmitter(() => mounted);
	let sink: NavigationSink | null = null;
	let moving = false;
	let downward = true;
	let lastTop = 0;
	/** scrollTop right after the layout's own compensation: the scroll events it causes are not the user's. */
	let ownTop: number | null = null;
	/** Where the last user scroll ended: Chrome can send one more scroll event there, which moves nothing. */
	let restedTop: number | null = null;
	let pumping: Promise<void> | null = null;
	let destroyed = false;
	const sizes = new Map<Element, string>();
	const speed = trackScrollSpeed();
	const spacers = createSpacers(doc);
	const releaseRoot = claimRoot(renderer, () => {
		destroyed = true;
		sink = null;
		resize.disconnect();
		for (const section of [...mounted]) unmount(section);
		spacers.clear();
		flow.remove();
	});
	const viewport = doc.createElement("div");
	viewport.className = "lf-scroll";
	viewport.tabIndex = 0;
	viewport.append(flow);

	const isIdle = () => !presses.isPressed() && !moving;
	const viewTop = () => viewport.getBoundingClientRect().top;
	const height = () => viewport.clientHeight;

	const resize = new ResizeObserver((entries) => {
		let changed = false;
		for (const { target, contentRect } of entries) {
			const size = `${contentRect.width}x${contentRect.height}`;
			const before = sizes.get(target);
			sizes.set(target, size);
			if (before !== undefined && before !== size) changed = true;
		}
		if (changed) relayout();
	});
	resize.observe(viewport);

	const build = (index: number): MountedSection => {
		const { el, textMap } = renderer.section(index);
		return { index, el, textMap };
	};

	const place = (section: MountedSection, side: Side) => {
		if (side === "below") {
			flow.append(section.el);
			mounted.push(section);
		} else {
			if (spacers.adjacent() === section.index) spacers.restore(section);
			else flow.prepend(section.el);
			mounted.unshift(section);
		}
		resize.observe(section.el);
		sections.emit();
	};

	const unmount = (section: MountedSection, leave = () => section.el.remove()) => {
		resize.unobserve(section.el);
		sizes.delete(section.el);
		leave();
		mounted = mounted.filter((s) => s !== section);
		sections.emit();
	};

	/** Keeps `anchor`'s top where it was across `change`, by rect deltas so fractional heights do not creep. */
	const compensated = (anchor: MountedSection, change: () => void) => {
		const before = anchor.el.getBoundingClientRect().top;
		change();
		const delta = anchor.el.getBoundingClientRect().top - before;
		if (delta === 0) return;
		viewport.scrollTop += delta;
		ownTop = viewport.scrollTop;
	};

	const textLeft = (side: Side) => {
		const box = flow.getBoundingClientRect();
		return side === "below"
			? box.bottom - viewport.getBoundingClientRect().bottom
			: viewTop() - (spacers.count() ? mounted[0].el.getBoundingClientRect() : box).top;
	};

	const neighbour = (side: Side) => {
		const edge = side === "below" ? mounted.at(-1) : mounted[0];
		if (!edge) return null;
		const index = edge.index + (side === "below" ? 1 : -1);
		return index >= 0 && index < model.sections.length ? index : null;
	};

	const wanted = (): { side: Side; index: number } | null => {
		const ahead = speed.fillViewports(isIdle()) * height();
		// A running scroll fills only ahead of it, and upward only into a spacer: a refill behind
		// it would drop what it just restored, and so on while the scroll runs.
		const back: Side[] = spacers.adjacent() === null ? [] : ["above"];
		const sides: Side[] = isIdle() ? ["below", "above"] : downward ? ["below"] : back;
		for (const side of sides) {
			const index = neighbour(side);
			if (index !== null && textLeft(side) < ahead) return { side, index };
		}
		return null;
	};

	/**
	 * At the cap, drops the section farthest on the other side, but only if that side keeps the
	 * fill threshold of text: otherwise `wanted()` refills it at once and fill and trim chase each
	 * other forever. When it cannot, the sections are short (the rest fit in a few viewports), so
	 * the cap gives way at idle rather than leave the reader stuck at the mounted edge.
	 */
	const makeRoom = (side: Side) => {
		if (mounted.length < maxMounted) return true;
		const clearance = FILL_VIEWPORTS * height();
		const box = viewport.getBoundingClientRect();
		if (side === "below") {
			const [first, next] = mounted;
			if (!next || next.el.getBoundingClientRect().top > box.top - clearance) return true;
			if (isIdle()) compensated(next, () => unmount(first));
			else unmount(first, () => spacers.hold(first, next));
			return true;
		}
		const last = mounted.at(-1);
		const prev = mounted.at(-2);
		if (!last || !prev || prev.el.getBoundingClientRect().bottom < box.bottom + clearance)
			return true;
		unmount(last);
		return true;
	};

	/** Spacers go once the scroll rests, before anything mounts there: a fill at rest never meets one. */
	const dropSpacers = () => {
		if (spacers.count()) compensated(mounted[0], spacers.clear);
	};

	/** Building a section is a task of its own and placing it another, so a fling sees no long task. */
	async function fill() {
		for (;;) {
			if (isIdle()) dropSpacers();
			const want = wanted();
			if (destroyed || !want || !makeRoom(want.side)) return;
			await yieldNow();
			if (destroyed) return;
			const section = build(want.index);
			await yieldNow();
			if (isIdle()) dropSpacers();
			if (destroyed || neighbour(want.side) !== want.index || !makeRoom(want.side)) continue;
			if (want.side === "below") place(section, "below");
			else if (isIdle() || spacers.adjacent() === want.index)
				compensated(mounted[0], () => place(section, "above"));
			else return;
		}
	}

	const pump = () => {
		pumping ??= fill().finally(() => {
			pumping = null;
		});
	};

	const isOwnScroll = () => ownTop !== null && Math.abs(viewport.scrollTop - ownTop) < 1;

	const onScroll = () => {
		const from = lastTop;
		lastTop = viewport.scrollTop;
		if (isOwnScroll()) {
			restedTop = null;
			return void speed.rebase(viewport.scrollTop);
		}
		ownTop = null;
		if (viewport.scrollTop === restedTop) return;
		restedTop = null;
		if (lastTop !== from) downward = lastTop > from;
		moving = true;
		speed.scrolled(viewport.scrollTop);
		sink?.scroll();
		pump();
		presses.scrolled();
	};

	const onScrollEnd = () => {
		const own = isOwnScroll();
		presses.scrollEnded(own);
		ownTop = null;
		if (own) return void sink?.rested();
		moving = false;
		restedTop = viewport.scrollTop;
		sink?.scrollEnd(viewport.scrollTop);
		pump();
	};

	const presses = watchScrollPresses(viewport, {
		press: () => sink?.press(),
		release: () => {
			sink?.release();
			pump();
		},
		isScrolling: () => moving,
		endScroll: onScrollEnd,
	});
	const onWheel = () => sink?.wheel();
	const onKey = () => sink?.key();

	const passive = { passive: true };
	viewport.addEventListener("scroll", onScroll, passive);
	viewport.addEventListener("scrollend", onScrollEnd);
	viewport.addEventListener("wheel", onWheel, passive);
	viewport.addEventListener("keydown", onKey);
	// A late face swap can rewrap lines without resizing a section.
	doc.fonts?.addEventListener("loadingdone", relayout);

	function relayout() {
		sink?.relayout();
		pump();
		sections.emit();
	}

	const mountAround = (word: number) => {
		for (const section of [...mounted]) unmount(section);
		spacers.clear();
		place(build(sectionOfWord(model, word).index), "below");
		return mounted[0];
	};

	/**
	 * A seek may rebuild around its word at once: the screen is about to show new text anyway.
	 * `topOf` is what lands at the top: an opening above the word needs the room, not the word's line.
	 */
	const ensureRoom = (section: MountedSection, topOf: () => number | undefined, room: number) => {
		const above = neighbour("above");
		const top = topOf();
		if (above !== null && top !== undefined && top - flow.getBoundingClientRect().top < room)
			place(build(above), "above");
		const below = neighbour("below");
		const at = topOf();
		if (
			below !== null &&
			at !== undefined &&
			flow.getBoundingClientRect().bottom - at < 2 * height()
		)
			place(build(below), "below");
		while (mounted.length > maxMounted) {
			const first = mounted[0];
			const last = mounted[mounted.length - 1];
			unmount(section.index - first.index > last.index - section.index ? first : last);
		}
	};

	/** An offset kept for a taller view would hide the word in this one: it goes to the top then. */
	const offsetInView = (section: MountedSection, kept: KeptWord) => {
		const line = lineRectOf(section, kept.word)?.height ?? 0;
		return kept.offsetPx > -line && kept.offsetPx + line <= height() ? kept.offsetPx : 0;
	};

	function goToWord(kept: KeptWord): number | null {
		dropSpacers();
		const section = sectionHolding(mounted, kept.word) ?? mountAround(kept.word);
		const inset = insetOf(kept);
		const offsetPx = offsetInView(section, kept);
		const opening = kept.opening && !offsetPx ? openingAbove(section, kept.word) : null;
		const topOf = () =>
			opening ? opening.getBoundingClientRect().top : lineRectOf(section, kept.word)?.top;
		ensureRoom(section, topOf, offsetPx + inset);
		const top = topOf();
		// The book starts at its very top: a cover or title image sits above word 0's line.
		const max = !kept.word && !offsetPx ? 0 : viewport.scrollHeight - viewport.clientHeight;
		// Rounded down: a line a fraction of a pixel above the top edge would be cut.
		const target =
			top === undefined
				? null
				: Math.floor(
						Math.min(Math.max(viewport.scrollTop + top - viewTop() - offsetPx - inset, 0), max),
					);
		// Under a pixel is the line's own sub-pixel top: scrolling to it would round a whole pixel off.
		if (target === null || Math.abs(target - viewport.scrollTop) < 1) {
			pump();
			return null;
		}
		viewport.scrollTop = target;
		// Own, not left to the controller's aim: at 1 fps a key can clear that aim before this scroll's event.
		ownTop = viewport.scrollTop;
		const aimed = ownTop;
		pump();
		return aimed;
	}

	const sample = (top = viewTop()): KeptWord | null => sampleAt(mounted, top);

	return {
		render: (host) => host.append(viewport),
		goToWord,
		sample,
		height,
		atEnd: () => viewport.scrollTop >= viewport.scrollHeight - viewport.clientHeight - 1,
		offsetOf(word) {
			const section = sectionHolding(mounted, word);
			const rect = section && lineRectOf(section, word);
			return rect ? rect.top - viewTop() : null;
		},
		// Words under the browse strip are covered, so they are not on screen.
		visibleWords: () =>
			wordsBetween(
				mounted,
				viewTop() + (options.jumpInsetPx?.() ?? 0),
				viewport.getBoundingClientRect().bottom,
			),
		rectsFor: (span) => rectsInSections(mounted, span),
		onUserNavigate(next) {
			sink = next;
			return () => {
				if (sink === next) sink = null;
			};
		},
		onSectionsChange: sections.subscribe,
		relayout,
		mountedSections: () => mounted.map((s) => s.index),
		settled: async () => {
			while (pumping) await pumping;
		},
		destroy() {
			releaseRoot();
			presses.destroy();
			doc.fonts?.removeEventListener("loadingdone", relayout);
			viewport.remove();
		},
	};
}
