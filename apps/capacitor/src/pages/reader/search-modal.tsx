import { useMemo, useRef, useState } from "react";
import { BOOK_KIND_LABEL } from "@/components/search/kinds";
import { SearchSheet } from "@/components/search/search-sheet";
import type { Highlight } from "@/services/db/schema";
import { searchBookHighlights } from "@/services/search/book-search";
import type {
	SearchResult as Hit,
	SearchGroup,
	SearchKind,
} from "@/services/search/library-search";
import { normalizeQuery } from "@/services/search/marked";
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
	/** Where a hit is, by its char offset or word; its share of the book by default. */
	placeOf?: { char: (offset: number) => string; word: (word: number) => string } | null;
	/** Why there is nothing to search, in place of the results. */
	status?: string | null;
	/** Where focus goes when it closes; the default is the element focused before it opened. */
	onCloseAutoFocus?: (event: Event) => void;
}

interface SearchResult {
	/** JS char offset of the match start in content */
	offset: number;
	/** 0 to 100 percentage position in the book */
	pct: number;
	parts: { text: string; highlight: boolean }[];
}

export const MAX_RESULTS = 100;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 60;

const HEADING_MARKER = /(^|\n)#{1,6} /g;

/** The text without `# ` line markers: in an old book the readers hide them; elsewhere such a line is rare enough to drop from a snippet. */
function snippetText(content: string, from: number, to: number): string {
	const atLineStart = from === 0 || content[from - 1] === "\n";
	return content
		.slice(from, to)
		.replace(HEADING_MARKER, (marker, lead: string, at: number) =>
			at === 0 && !atLineStart ? marker : lead,
		);
}

export function buildResults(content: string, query: string): SearchResult[] {
	if (!query) return [];
	const lower = content.toLowerCase();
	const lowerQuery = query.toLowerCase();
	const qLen = query.length;
	const contentLen = content.length;
	const results: SearchResult[] = [];

	let pos = 0;
	while (pos < contentLen && results.length < MAX_RESULTS) {
		const idx = lower.indexOf(lowerQuery, pos);
		if (idx === -1) break;

		const snippetStart = Math.max(0, idx - SNIPPET_BEFORE);
		const snippetEnd = Math.min(contentLen, idx + qLen + SNIPPET_AFTER);
		const before = (snippetStart > 0 ? "…" : "") + snippetText(content, snippetStart, idx);
		const match = content.slice(idx, idx + qLen);
		const after =
			snippetText(content, idx + qLen, snippetEnd) + (snippetEnd < contentLen ? "…" : "");

		results.push({
			offset: idx,
			pct: Math.round((idx / contentLen) * 100),
			parts: [
				{ text: before, highlight: false },
				{ text: match, highlight: true },
				{ text: after, highlight: false },
			],
		});

		pos = idx + qLen;
	}

	return results;
}

/** The text hits as rows, each at its char offset (its id) and where it is. */
function textGroup(
	content: string,
	query: string,
	placeOf: (r: SearchResult) => string,
): SearchGroup | null {
	const found = buildResults(content, query);
	if (found.length === 0) return null;
	const items = found.map((r): Hit => {
		const [before, match] = r.parts;
		const from = before?.text.length ?? 0;
		return {
			kind: "text",
			id: String(r.offset),
			bookId: null,
			bookTitle: null,
			title: {
				text: r.parts.map((p) => p.text).join(""),
				matches: [[from, from + (match?.text.length ?? 0)]],
			},
			sub: null,
			detail: null,
			word: null,
			place: placeOf(r),
			date: null,
		};
	});
	return { kind: "text", count: items.length, isCapped: items.length === MAX_RESULTS, items };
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
	const { placeOf } = props;
	const groups = useMemo(() => {
		const text = textGroup(content, query, (r) =>
			placeOf ? placeOf.char(r.offset) : formatPercent(r.pct),
		);
		const found = searchBookHighlights(highlights, query, wordCount);
		const marks = placeOf
			? found.map((h) => (h.word === null ? h : { ...h, place: placeOf.word(h.word) }))
			: found;
		return [
			...(text ? [text] : []),
			...(marks.length > 0
				? [{ kind: "highlight" as const, count: marks.length, items: marks }]
				: []),
		];
	}, [content, query, highlights, wordCount, placeOf]);
	const isCapped = groups[0]?.kind === "text" && groups[0].isCapped;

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
			note={
				isCapped && (
					<p className="m-0 pt-3 text-muted-foreground text-xs">
						Only the first {MAX_RESULTS} hits in the text are listed.
					</p>
				)
			}
			onCloseAutoFocus={props.onCloseAutoFocus}
		/>
	);
}
