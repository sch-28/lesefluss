import type { Block, DiscussionItem } from "@lesefluss/core";
import { useEffect, useMemo, useState } from "react";
import type { DiscussionTick } from "@/pages/reader/buddy-read-markers";
import { type BookModel, wordAtOrAfterChar } from "../model/book-model";
import { lastIndexAtOrBefore } from "./book-outline";
import type { AnnotationTap } from "./use-annotation-taps";
import type { LayoutView } from "./use-layout-view";

type Input = {
	items: readonly DiscussionItem[] | undefined;
	model: BookModel | undefined;
	view: LayoutView | null;
	/** False in RSVP, which shows no text to mark. */
	hasText: boolean;
	openThread(ids: string[]): void;
};

function groupBy<K>(items: readonly DiscussionItem[], keyOf: (item: DiscussionItem) => K) {
	const groups = new Map<K, DiscussionItem[]>();
	for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
	return [...groups];
}

/** Where each innermost block starts: a chapter's <section>, a list or a quote holds many paragraphs. */
function leafStartWords({ markup, wordChars }: BookModel): number[] {
	const leaves = (blocks: readonly Block[]): Block[] =>
		blocks.flatMap((b) => (b.children?.length ? leaves(b.children) : [b]));
	const words = new Set(leaves(markup.blocks).map((b) => wordAtOrAfterChar(wordChars, b.start)));
	return [...words].filter((w) => w < wordChars.length).sort((a, b) => a - b);
}

/** The block's first words, naming the place of a button that sits apart from the text. */
function opening({ text, wordChars }: BookModel, word: number) {
	const end = wordChars[word + 5] ?? text.length;
	return text.slice(wordChars[word], end).replace(/\s+/g, " ").trim();
}

/**
 * Where the discussion's items sit: a tick per percent on the progress bar, and
 * a marker at the end of each block holding some, with a button for screen
 * readers and keyboards, since the marker layer is hidden from them.
 */
export function useDiscussionPlaces({ items, model, view, hasText, openThread }: Input) {
	const wordCount = model?.wordChars.length ?? 0;
	const ticks = useMemo((): DiscussionTick[] => {
		if (!items?.length || wordCount <= 0) return [];
		const percentOf = (i: DiscussionItem) =>
			Math.min(100, Math.round((i.startWord / wordCount) * 100));
		return groupBy(items, percentOf).map(([percent, group]) => ({
			key: String(percent),
			percent,
			count: group.length,
			onTap: () => openThread(group.map((i) => i.id)),
		}));
	}, [items, wordCount, openThread]);
	const starts = useMemo(() => (model ? leafStartWords(model) : []), [model]);
	const blocks = useMemo(() => {
		if (!hasText || !items?.length || !starts.length) return [];
		const blockOf = (i: DiscussionItem) => starts[lastIndexAtOrBefore(starts, i.startWord)];
		return groupBy(items, blockOf).map(([word, group]) => ({ word, ids: group.map((i) => i.id) }));
	}, [items, starts, hasText]);
	const markers = view?.overlays.discussion;
	// A string, so a placing with the same words renders nothing.
	const [shown, setShown] = useState("");
	useEffect(() => {
		markers?.onShown((words) => setShown(words.join()));
		markers?.set(blocks.map(({ word, ids }) => ({ word, count: ids.length })));
		return () => markers?.onShown(null);
	}, [markers, blocks]);
	// A marker hit is always taken, so the tap never reaches the word, the page turn or the bar.
	const tap = ({ discussion }: AnnotationTap) => {
		if (discussion === null) return false;
		const block = blocks.find((b) => b.word === discussion);
		if (block) openThread(block.ids);
		return true;
	};
	// Only the placed markers' blocks: a tab stop per block in the whole book would bury the bar.
	const buttons = blocks.map(({ word, ids }) => {
		if (!shown.split(",").includes(String(word))) return null;
		const count = ids.length === 1 ? "1 comment" : `${ids.length} comments`;
		return (
			<button
				key={word}
				type="button"
				className="reader-discussion-sr sr-only"
				aria-label={model ? `${count}, at “${opening(model, word)}…”` : count}
				onClick={() => openThread(ids)}
			>
				{count}
			</button>
		);
	});
	return { ticks, tap, buttons };
}
