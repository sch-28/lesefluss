import { type MountedSection, type ReaderLayout, sectionHolding } from "../layouts/layout";
import { keepBadgeInClip } from "./badge-edges";
import { blockOf } from "./block-of";
import { createDiscussionMarkers, type DiscussionMarkers } from "./discussion-markers";
import { createReadingRuler, type ReadingRuler } from "./reading-ruler";

export type Badge = { word: number; color: string; initial: string; image?: string | null };
export type GoalMark = { word: number; label: string; isMet: boolean };

export type Overlays = {
	setBadges(badges: readonly Badge[]): void;
	setGoal(goal: GoalMark | null): void;
	/** The word of the badge drawn under this point; the layer itself lets taps through. */
	badgeAt(x: number, y: number): number | null;
	ruler: ReadingRuler;
	discussion: DiscussionMarkers;
	dispose(): void;
};

/**
 * Glossary badges and the goal line as positioned elements in one layer beside
 * the sections, placed from the words' boxes once per layout. Nothing in the
 * text moves, and scrolling or a page turn carries the layer with the text.
 */
export function createOverlays(
	root: HTMLElement,
	layout: Pick<ReaderLayout, "onSectionsChange" | "relayout">,
): Overlays {
	const doc = root.ownerDocument;
	const layer = doc.createElement("div");
	layer.className = "lf-overlays";
	layer.dataset.nc = "";
	layer.setAttribute("aria-hidden", "true");
	let sections: readonly MountedSection[] = [];
	let badges: readonly Badge[] = [];
	let goal: GoalMark | null = null;
	const ruler = createReadingRuler(root, layout);
	const discussion = createDiscussionMarkers(root, layout);

	const at = (el: HTMLElement, rect: DOMRect, origin: DOMRect, top = rect.top) => {
		el.style.left = `${rect.left - origin.left}px`;
		el.style.top = `${top - origin.top}px`;
		return el;
	};

	const badgeEl = (badge: Badge, origin: DOMRect) => {
		const range = sectionHolding(sections, badge.word)?.textMap.wordRange(badge.word);
		const rect = range?.getClientRects()[0];
		if (!range || !rect) return null;
		const el = doc.createElement("span");
		el.className = "glossary-inline-avatar lf-badge";
		el.dataset.word = String(badge.word);
		el.style.background = badge.image
			? `center / cover no-repeat url(${JSON.stringify(badge.image)}), ${badge.color}`
			: badge.color;
		if (!badge.image) el.dataset.initial = badge.initial;
		keepBadgeInClip(el, rect, range.startContainer.parentElement?.closest(".lf-chunk"));
		return at(el, rect, origin);
	};

	/** Under the last line of the block that ends today's target, in its bottom margin. */
	const goalEl = (mark: GoalMark, origin: DOMRect) => {
		const fragments = blockOf(sections, mark.word)?.getClientRects();
		const last = fragments?.[fragments.length - 1];
		if (!last) return null;
		const el = doc.createElement("div");
		el.className = "reader-goal-divider lf-goal";
		el.classList.toggle("reader-goal-divider--passed", mark.isMet);
		el.dataset.testid = "goal-divider";
		el.dataset.passed = String(mark.isMet);
		el.style.width = `${last.width}px`;
		const label = doc.createElement("span");
		label.className = "reader-goal-divider-label";
		label.textContent = `${mark.isMet ? "✓ " : ""}today ${mark.label}`;
		const line = () =>
			Object.assign(doc.createElement("span"), { className: "reader-goal-divider-line" });
		el.append(line(), label, line());
		return at(el, last, origin, last.bottom);
	};

	const place = () => {
		if (layer.parentNode !== root) root.append(layer);
		const origin = root.getBoundingClientRect();
		const els = badges.map((b) => badgeEl(b, origin));
		els.push(goal && goalEl(goal, origin));
		layer.replaceChildren(...els.filter((el) => el !== null));
		const page = root.closest(".lf-pages-clip")?.getBoundingClientRect();
		const cut = layer.querySelector(".lf-goal");
		if (page && cut && cut.getBoundingClientRect().bottom > page.bottom) cut.remove();
	};

	const stop = layout.onSectionsChange((next) => {
		sections = next;
		place();
	});

	return {
		ruler,
		discussion,
		setBadges(next) {
			badges = next;
			place();
		},
		setGoal(next) {
			goal = next;
			place();
		},
		badgeAt(x, y) {
			for (const el of layer.querySelectorAll<HTMLElement>(".lf-badge")) {
				const r = el.getBoundingClientRect();
				if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
					return Number(el.dataset.word);
			}
			return null;
		},
		dispose() {
			stop();
			ruler.dispose();
			discussion.dispose();
			layer.remove();
		},
	};
}
