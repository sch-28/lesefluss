import { Button } from "@lesefluss/ui/button";
import { useMemo, useRef, useState } from "react";
import { BOOK_KIND_LABEL } from "@/components/search/kinds";
import { SearchSheet } from "@/components/search/search-sheet";
import type { Highlight } from "@/services/db/schema";
import { searchBookHighlights } from "@/services/search/book-search";
import {
	BOOK_HIT_LIMIT,
	BOOK_STEP_LIMIT,
	findInText,
	type TextHit,
} from "@/services/search/find-in-text";
import type {
	SearchResult as Hit,
	SearchGroup,
	SearchKind,
} from "@/services/search/library-search";
import { type Marked, normalizeQuery } from "@/services/search/marked";
import { SNIPPET_CHARS, snippetAround, withoutHeadingMarkers } from "@/services/search/text-marks";
import { formatPercent } from "@/utils/format-percent";

export interface SearchModalProps {
	isOpen: boolean;
	onClose: () => void;
	content: string;
	/** The match's char offset and the query it matched, for hit navigation. */
	onJump: (charOffset: number, query: string) => void;
	highlights: readonly Highlight[];
	wordCount: number;
	/** A jump preview to a highlight's word: the saved place stays until Read here. */
	onJumpWord: (word: number) => void;
	initialQuery?: string;
	/** The char offset of the place on screen: a long list offers the next hit from there. */
	fromChar?: number;
	/** Where a hit is, by its char offset or word; its share of the book by default. */
	placeOf?: { char: (offset: number) => string; word: (word: number) => string } | null;
	/** Why there is nothing to search, in place of the results. */
	status?: string | null;
	/** Where focus goes when it closes; the default is the element focused before it opened. */
	onCloseAutoFocus?: (event: Event) => void;
}

const SNIPPET_LEAD = 80;

/** A hit's line, from a little before its first word, its words marked and heading markers dropped. */
export function hitSnippet(content: string, hit: TextHit): Marked {
	const from = Math.max(0, hit.start - SNIPPET_LEAD);
	const to = Math.min(content.length, hit.start + SNIPPET_CHARS);
	const slice: Marked = {
		text: content.slice(from, to),
		matches: hit.matches.filter(([, end]) => end <= to).map(([s, e]) => [s - from, e - from]),
	};
	const clean = withoutHeadingMarkers(slice, from === 0 || content[from - 1] === "\n");
	const line = snippetAround(clean);
	return from > 0 && !line.text.startsWith("…")
		? { text: `…${line.text}`, matches: line.matches.map(([s, e]) => [s + 1, e + 1]) }
		: line;
}

/** The first `rows` text hits, each at its char offset (its id) and where it is, with the count of all. */
function textGroup(
	content: string,
	found: readonly TextHit[],
	rows: number,
	placeOf: (offset: number) => string,
): SearchGroup {
	const items = found.slice(0, rows).map(
		(hit): Hit => ({
			kind: "text",
			id: String(hit.start),
			bookId: null,
			bookTitle: null,
			title: hitSnippet(content, hit),
			sub: null,
			detail: null,
			word: null,
			place: placeOf(hit.start),
			date: null,
		}),
	);
	return {
		kind: "text",
		count: found.length,
		isCapped: found.length === BOOK_STEP_LIMIT,
		items,
	};
}

/** Search inside the open book: its text, and its highlights and notes. */
export default function SearchModal(props: SearchModalProps) {
	const { isOpen, onClose, content, onJump, highlights, wordCount, onJumpWord } = props;
	const [input, setInput] = useState("");
	const [kind, setKind] = useState<SearchKind | null>("text");
	const [wasOpen, setWasOpen] = useState(isOpen);
	if (isOpen !== wasOpen) {
		setWasOpen(isOpen);
		if (isOpen) setKind("text");
	}

	const lastInitialRef = useRef<string | undefined>(undefined);
	if (isOpen && props.initialQuery && props.initialQuery !== lastInitialRef.current) {
		lastInitialRef.current = props.initialQuery;
		setInput(props.initialQuery);
		setKind("text");
	}
	if (!isOpen) lastInitialRef.current = undefined;

	const query = normalizeQuery(input);
	const [rows, setRows] = useState(BOOK_HIT_LIMIT);
	const [listedQuery, setListedQuery] = useState(query);
	if (query !== listedQuery) {
		setListedQuery(query);
		setRows(BOOK_HIT_LIMIT);
	}
	const { placeOf, fromChar = 0 } = props;
	const hits = useMemo(() => findInText(content, query, BOOK_STEP_LIMIT), [content, query]);
	const charPlace = useMemo(
		() => (offset: number) =>
			placeOf ? placeOf.char(offset) : formatPercent(Math.round((offset / content.length) * 100)),
		[content, placeOf],
	);
	const groups = useMemo(() => {
		const found = searchBookHighlights(highlights, query, wordCount);
		const marks = placeOf
			? found.map((h) => (h.word === null ? h : { ...h, place: placeOf.word(h.word) }))
			: found;
		return [
			...(hits.length > 0 ? [textGroup(content, hits, rows, charPlace)] : []),
			...(marks.length > 0
				? [{ kind: "highlight" as const, count: marks.length, items: marks }]
				: []),
		];
	}, [content, query, hits, rows, charPlace, highlights, wordCount, placeOf]);
	const next = hits.length > BOOK_HIT_LIMIT ? hits.find((hit) => hit.end > fromChar) : undefined;

	const open = (hit: Hit) => {
		if (hit.kind === "text") onJump(Number(hit.id), query);
		else if (hit.word !== null) onJumpWord(hit.word);
		onClose();
	};

	return (
		<SearchSheet
			isOpen={isOpen}
			onClose={onClose}
			description="Find a word or phrase in this book, or in its highlights and notes, and jump to it"
			fieldLabel="Search in book"
			placeholder="Search in book…"
			emptyHint="Type to search through the book text, highlights and notes."
			query={input}
			onQueryChange={setInput}
			groups={groups}
			kind={kind}
			onKindChange={setKind}
			labels={BOOK_KIND_LABEL}
			onOpen={open}
			status={props.status}
			lead={
				next &&
				next !== hits[0] && (
					<Button
						variant="outline"
						className="mb-3 w-full md:w-fit"
						onClick={() => {
							onJump(next.start, query);
							onClose();
						}}
					>
						Next hit from here
						<span className="font-normal text-muted-foreground">{charPlace(next.start)}</span>
					</Button>
				)
			}
			note={
				(kind === "text" || groups.length === 1) &&
				hits.length > rows && (
					<Button
						variant="ghost"
						className="mt-3 w-full md:w-fit"
						onClick={() => setRows((shown) => shown + BOOK_HIT_LIMIT)}
					>
						Show more hits
					</Button>
				)
			}
			onCloseAutoFocus={props.onCloseAutoFocus}
		/>
	);
}
