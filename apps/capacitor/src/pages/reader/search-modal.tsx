/**
 * SearchModal: bottom drawer for searching book text.
 *
 * Case-insensitive scan over the full content string. Results show a ~60-char
 * snippet around each match (match bolded) plus a right-aligned % position
 * indicator. Capped at MAX_RESULTS to avoid overwhelming the list.
 * Tap a result jumps to that byte offset and closes the drawer.
 */

import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { SearchField } from "@lesefluss/ui/search-field";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatPercent } from "@/utils/format-percent";

export interface SearchModalProps {
	isOpen: boolean;
	onClose: () => void;
	content: string;
	/** The match's char offset and the query it matched, for hit navigation. */
	onJump: (charOffset: number, query: string) => void;
	theme?: string;
	initialQuery?: string;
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

const SearchModal: React.FC<SearchModalProps> = ({
	isOpen,
	onClose,
	content,
	onJump,
	theme,
	initialQuery,
	onCloseAutoFocus,
}) => {
	const [query, setQuery] = useState("");
	const inputRef = useRef<HTMLInputElement>(null);

	const lastInitialRef = useRef<string | undefined>(undefined);
	if (isOpen && initialQuery && initialQuery !== lastInitialRef.current) {
		lastInitialRef.current = initialQuery;
		setQuery(initialQuery);
	}
	if (!isOpen) {
		lastInitialRef.current = undefined;
	}

	useEffect(() => {
		if (isOpen) {
			// Delay so the drawer mount animation doesn't steal focus.
			const t = setTimeout(() => inputRef.current?.focus(), 100);
			return () => clearTimeout(t);
		}
	}, [isOpen]);

	const results = useMemo(() => buildResults(content, query.trim()), [content, query]);

	const handleResultTap = useCallback(
		(charOffset: number) => {
			onJump(charOffset, query.trim());
			onClose();
		},
		[onJump, onClose, query],
	);

	const resultCount = results.length;
	const isCapped = resultCount === MAX_RESULTS;

	return (
		<Drawer
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) {
					setQuery("");
					onClose();
				}
			}}
		>
			<DrawerContent
				className={theme ? `reader-theme-${theme}` : undefined}
				onCloseAutoFocus={onCloseAutoFocus}
			>
				<DrawerHeader className="flex flex-row items-center justify-between gap-2 pb-2">
					<DrawerTitle className="flex-1">Search</DrawerTitle>
					<DrawerDescription className="sr-only">
						Find a word or phrase in this book and jump to it
					</DrawerDescription>
					<Button variant="ghost" size="sm" onClick={onClose}>
						Close
					</Button>
				</DrawerHeader>

				<div className="flex flex-col overflow-hidden">
					{/* pt-1: the column clips, and the focus ring reaches 3px above the field. */}
					<div className="px-5 pt-1 pb-3">
						<SearchField
							ref={inputRef}
							aria-label="Search in book"
							placeholder="Search in book…"
							value={query}
							onValueChange={setQuery}
							autoComplete="off"
							autoCorrect="off"
							autoCapitalize="off"
							spellCheck={false}
						/>
					</div>

					{query.trim() && (
						<p className="m-0 px-5 pb-2 text-muted-foreground text-xs">
							{resultCount === 0
								? "No results"
								: isCapped
									? `${MAX_RESULTS}+ results`
									: `${resultCount} result${resultCount === 1 ? "" : "s"}`}
						</p>
					)}

					{results.length > 0 && (
						<ul className="m-0 flex flex-col overflow-y-auto pb-6">
							{results.map((r) => (
								<li key={r.offset}>
									<button
										type="button"
										onClick={() => handleResultTap(r.offset)}
										className="flex w-full items-center gap-3 border-border border-t px-5 py-3 text-left transition-colors hover:bg-muted"
									>
										<p className="m-0 flex-1 text-foreground text-sm leading-snug">
											{r.parts.map((p, i) =>
												p.highlight ? (
													// biome-ignore lint/suspicious/noArrayIndexKey: fixed 3-element [before, match, after]
													<strong key={i} className="bg-mark px-0.5">
														{p.text}
													</strong>
												) : (
													// biome-ignore lint/suspicious/noArrayIndexKey: fixed 3-element [before, match, after]
													<span key={i}>{p.text}</span>
												),
											)}
										</p>
										<span className="shrink-0 text-muted-foreground text-xs tabular-nums">
											{formatPercent(r.pct)}
										</span>
									</button>
								</li>
							))}
						</ul>
					)}

					{!query.trim() && (
						<p className="m-0 px-5 py-8 text-center text-muted-foreground text-sm">
							Type to search through the book text.
						</p>
					)}
				</div>
			</DrawerContent>
		</Drawer>
	);
};

export default SearchModal;
