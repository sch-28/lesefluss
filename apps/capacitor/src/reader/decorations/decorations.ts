import type { MountedSection, WordSpan } from "../layouts/layout";

export const HIGHLIGHT_GROUPS = ["yellow", "blue", "orange", "pink"] as const;
export type DecorationGroup =
	| `highlight-${(typeof HIGHLIGHT_GROUPS)[number]}`
	| "selection"
	| "search"
	| "search-current"
	| "glossary"
	| "active";

/** The `::highlight()` name of a group, as reader.css styles it. */
export const highlightName = (group: DecorationGroup) => `lf-${group}`;

type RangeSet = Pick<Highlight, "add" | "delete"> & { priority: number };

/** The page's highlight registry; tests pass their own. */
export type HighlightRegistry = {
	create(): RangeSet;
	set(name: string, highlight: RangeSet): void;
	delete(name: string): void;
};

/** CSS.highlights, or null in a WebView without the Custom Highlight API (Chrome < 105). */
export function cssHighlightRegistry(): HighlightRegistry | null {
	if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight === "undefined")
		return null;
	return {
		create: () => new Highlight(),
		set: (name, highlight) => CSS.highlights.set(name, highlight as Highlight),
		delete: (name) => CSS.highlights.delete(name),
	};
}

/** Later groups paint over earlier ones where they overlap. */
const PRIORITY: Record<DecorationGroup, number> = {
	glossary: 0,
	selection: 1,
	"highlight-yellow": 2,
	"highlight-blue": 2,
	"highlight-orange": 2,
	"highlight-pink": 2,
	search: 3,
	"search-current": 4,
	active: 5,
};

export type Decorations = {
	/** The mounted sections changed: only they hold ranges. */
	sync(sections: readonly MountedSection[]): void;
	/** Replaces a group's spans, words `[start, end)`. */
	set(group: Exclude<DecorationGroup, "active">, spans: readonly WordSpan[]): void;
	/** The word RSVP or the voice is on, or null. */
	setActiveWord(word: number | null): void;
	/** Ranges registered for a mounted section, for tests. */
	rangeCount(sectionIndex?: number): number;
	dispose(): void;
};

/** A Range over `span` clipped to the section, or null when they do not meet. */
function rangeIn(section: MountedSection, span: WordSpan): Range | null {
	const { startWord, endWord } = section.textMap.section;
	const first = Math.max(span.start, startWord);
	const last = Math.min(span.end, endWord) - 1;
	if (last < first) return null;
	const range = section.textMap.wordRange(first);
	const end = last === first ? range : section.textMap.wordRange(last);
	if (!range || !end) return null;
	range.setEnd(end.endContainer, end.endOffset);
	return range;
}

/**
 * Decorations as Ranges in highlight groups: painting them never touches the
 * book's DOM, so it costs no relayout. WebKit's cost grows with every
 * registered range (bug 323171), so a section's ranges exist only while it is
 * mounted.
 */
export function createDecorations(registry = cssHighlightRegistry()): Decorations {
	const spans = new Map<DecorationGroup, readonly WordSpan[]>();
	const groups = new Map<DecorationGroup, RangeSet>();
	const held = new Map<MountedSection, Map<DecorationGroup, Range[]>>();
	let active: number | null = null;

	const groupOf = (group: DecorationGroup) => {
		let set = groups.get(group);
		if (!set && registry) {
			set = registry.create();
			set.priority = PRIORITY[group];
			registry.set(highlightName(group), set);
			groups.set(group, set);
		}
		return set;
	};

	const spansOf = (group: DecorationGroup): readonly WordSpan[] =>
		group === "active"
			? active === null
				? []
				: [{ start: active, end: active + 1 }]
			: (spans.get(group) ?? []);

	const addGroup = (section: MountedSection, group: DecorationGroup) => {
		const set = groupOf(group);
		if (!set) return;
		const { startWord, endWord } = section.textMap.section;
		const ranges: Range[] = [];
		for (const span of spansOf(group)) {
			if (span.end <= startWord || span.start >= endWord) continue;
			const range = rangeIn(section, span);
			if (!range) continue;
			set.add(range);
			ranges.push(range);
		}
		held.get(section)?.set(group, ranges);
	};

	const dropGroup = (section: MountedSection, group: DecorationGroup) => {
		const set = groups.get(group);
		for (const range of held.get(section)?.get(group) ?? []) set?.delete(range);
		held.get(section)?.delete(group);
	};

	const refresh = (group: DecorationGroup) => {
		for (const section of held.keys()) {
			dropGroup(section, group);
			addGroup(section, group);
		}
	};

	return {
		sync(sections) {
			for (const section of [...held.keys()]) {
				if (sections.includes(section)) continue;
				for (const group of [...(held.get(section)?.keys() ?? [])]) dropGroup(section, group);
				held.delete(section);
			}
			for (const section of sections) {
				if (held.has(section)) continue;
				held.set(section, new Map());
				for (const group of [...spans.keys(), "active" as const]) addGroup(section, group);
			}
		},
		set(group, next) {
			spans.set(group, next);
			refresh(group);
		},
		setActiveWord(word) {
			if (word === active) return;
			active = word;
			refresh("active");
		},
		rangeCount(sectionIndex) {
			let count = 0;
			for (const [section, byGroup] of held) {
				if (sectionIndex !== undefined && section.index !== sectionIndex) continue;
				for (const ranges of byGroup.values()) count += ranges.length;
			}
			return count;
		},
		dispose() {
			for (const group of groups.keys()) registry?.delete(highlightName(group));
			groups.clear();
			held.clear();
		},
	};
}
