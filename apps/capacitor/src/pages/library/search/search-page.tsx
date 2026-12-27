import { SearchField } from "@lesefluss/ui/search-field";
import { cn } from "@lesefluss/ui/utils";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { LoaderCircle, Search } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/empty-state";
import { PageBody } from "@/components/page-body";
import { SearchKindChips } from "@/components/search/search-kind-chips";
import { SearchResults, shownResults } from "@/components/search/search-results";
import { VirtualKindList } from "@/components/search/virtual-kind-list";
import { useMediaQuery, WIDE_QUERY } from "@/hooks/use-media-query";
import GlossaryEntryModal from "@/pages/reader/glossary-entry-modal";
import { useGlossaryEditor } from "@/pages/reader/use-glossary-editor";
import { queryHooks } from "@/services/db/hooks";
import type { SearchKind, SearchResult } from "@/services/search/library-search";
import { normalizeQuery, QUERY_MAX } from "@/services/search/marked";
import { textPlace, textPlaceKey } from "@/services/search/text-place";
import { useDebounced } from "@/utils/use-debounced";
import { resultTarget } from "./open-result";
import { SearchPreview } from "./search-preview";
import { TextSearchNote } from "./text-search-note";
import { useSearchResults, useTextCoverage } from "./use-search-results";

export const SEARCH_DEBOUNCE_MS = 200;

/** The word a text hit opens at; without the book's text it opens at the saved place. */
async function wordOfChar(
	queryClient: QueryClient,
	bookId: string,
	char: number,
): Promise<number | undefined> {
	const place = await queryClient
		.fetchQuery({ queryKey: textPlaceKey(bookId, char), queryFn: () => textPlace(bookId, char) })
		.catch(() => null);
	return place?.word;
}
const NO_COVERS: ReadonlyMap<string, string> = new Map();

/** Everything in the library that matches: books, highlights and notes, bookmarks, glossary. */
export default function LibrarySearchPage({ q, kind }: { q: string; kind: SearchKind | null }) {
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const [input, setInput] = useState(q);
	const query = useDebounced(input, SEARCH_DEBOUNCE_MS);
	const { groups, isStale, text } = useSearchResults(query);
	const coverage = useTextCoverage();
	const covers = queryHooks.useBooks().data?.covers ?? NO_COVERS;
	const isWide = useMediaQuery(WIDE_QUERY);
	const [pickedId, setPickedId] = useState<string | null>(null);
	const glossary = useGlossaryEditor("", []);

	useEffect(() => {
		const next = normalizeQuery(query);
		if (next === q) return;
		void navigate({
			to: "/tabs/library/search",
			search: (prev) => ({ ...prev, q: next || undefined }),
			replace: true,
		});
	}, [query, q, navigate]);

	const shownKind = kind && groups?.some((g) => g.kind === kind) ? kind : null;
	const setKind = (next: SearchKind | null) =>
		void navigate({
			to: "/tabs/library/search",
			search: (prev) => ({ ...prev, kind: next ?? undefined }),
			replace: true,
		});

	const open = async (result: SearchResult) => {
		const target = resultTarget(result);
		if (target.kind === "glossary-sheet") {
			if (result.glossaryEntry) glossary.open(result.glossaryEntry);
			return;
		}
		const at =
			target.char === undefined
				? target.at
				: await wordOfChar(queryClient, target.bookId, target.char);
		// A text hit carries the query, so the reader marks its words there.
		const marks = target.char === undefined ? {} : { q: normalizeQuery(query) };
		void navigate({
			to: "/tabs/reader/$id",
			params: { id: target.bookId },
			search: at === undefined ? {} : { at, ...marks },
		});
	};

	const visible = (shownKind ? groups?.filter((g) => g.kind === shownKind) : groups) ?? [];
	const results = visible.flatMap((g) => g.items);
	const rows = shownResults(groups ?? [], shownKind);
	const first = rows[0];
	const picked = isWide ? (results.find((r) => r.id === pickedId) ?? first ?? null) : null;
	const hasQuery = normalizeQuery(input) !== "";
	const isTyping = normalizeQuery(input) !== normalizeQuery(query);
	const listRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (pickedId)
			listRef.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
	}, [pickedId]);
	const onFieldKey = (e: KeyboardEvent) => {
		if (e.nativeEvent.isComposing || !hasQuery || isTyping || isStale || !first) return;
		if (e.key === "Enter") void open(picked ?? first);
		else if (isWide && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
			e.preventDefault();
			const at = rows.findIndex((r) => r.id === picked?.id) + (e.key === "ArrowDown" ? 1 : -1);
			setPickedId(rows[Math.min(Math.max(at, 0), rows.length - 1)].id);
		}
	};
	const textNote = <TextSearchNote coverage={coverage} failed={text.failed} onRetry={text.retry} />;
	const isLoading = groups === null || normalizeQuery(query) === "";

	return (
		<div className="bg-background text-foreground" data-testid="library-search-page">
			<PageHeader
				title="Search"
				isTitleHidden
				width="grid"
				backTo="/tabs/library"
				left={
					<SearchField
						className="min-w-0 flex-[999]"
						value={input}
						onValueChange={(v) => setInput(v.slice(0, QUERY_MAX))}
						onKeyDown={onFieldKey}
						placeholder="Search books, text and notes"
						aria-label="Search everywhere"
						maxLength={QUERY_MAX}
						autoFocus
					/>
				}
			/>
			<PageBody width="grid">
				{!hasQuery ? (
					<EmptyState icon={Search} title="Search everywhere" page>
						Find books by title or author, words inside your books, and words in your highlights and
						their notes, bookmarks and glossary.
					</EmptyState>
				) : isLoading ? (
					<div
						className="flex min-h-64 items-center justify-center"
						role="status"
						aria-label="Searching"
					>
						<LoaderCircle
							aria-hidden="true"
							className="size-8 text-muted-foreground motion-safe:animate-spin"
						/>
					</div>
				) : groups.length === 0 ? (
					<EmptyState
						icon={Search}
						title={text.failed ? "Search failed" : "Nothing found"}
						page
						action={textNote}
					>
						{text.failed
							? "Nothing else in your library matches."
							: `Nothing in your library matches "${normalizeQuery(query)}".`}
					</EmptyState>
				) : (
					<div
						className={cn("flex flex-col gap-3", (isStale || isTyping) && "opacity-60")}
						aria-busy={isStale || isTyping}
					>
						<SearchKindChips groups={groups} kind={shownKind} onKindChange={setKind} />
						<div
							ref={listRef}
							className="lg:grid lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] lg:gap-6"
						>
							<SearchResults
								groups={groups}
								kind={shownKind}
								covers={covers}
								selectedId={picked?.id ?? null}
								onKindChange={setKind}
								kindList={VirtualKindList}
								onOpen={isWide ? (r) => setPickedId(r.id) : (r) => void open(r)}
							/>
							{isWide && (
								<div className="sticky top-[calc(var(--safe-top)+4rem)] self-start">
									<SearchPreview
										result={picked}
										query={normalizeQuery(query)}
										onOpen={(r) => void open(r)}
									/>
								</div>
							)}
						</div>
						{textNote}
					</div>
				)}
			</PageBody>
			<GlossaryEntryModal
				entry={glossary.entry}
				currentBookId={null}
				firstMentionContext={null}
				onClose={glossary.close}
				onSave={glossary.save}
				onDelete={glossary.remove}
				onJumpFirst={() => {}}
				onJumpNext={() => {}}
			/>
		</div>
	);
}
