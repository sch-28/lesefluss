import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { CARD, CARD_BODY } from "@/components/card";
import { KIND_ICON, KIND_LABEL } from "@/components/search/kinds";
import { MarkedText } from "@/components/search/marked-text";
import { TextHitPlace } from "@/components/search/text-hit-place";
import { SECTION_TITLE } from "@/components/section-header";
import type { SearchResult } from "@/services/search/library-search";
import { markMatches } from "@/services/search/marked";
import { formatRelative } from "@/utils/date-utils";
import { openLabel } from "./open-result";

/** The wide layout's side pane: the picked hit in full and the way to open it. */
export function SearchPreview({
	result,
	query,
	onOpen,
}: {
	result: SearchResult | null;
	query: string;
	onOpen: (result: SearchResult) => void;
}) {
	if (!result) return null;
	const Icon = KIND_ICON[result.kind];
	const isNamed = result.kind === "book" || result.kind === "glossary";
	const heading = isNamed ? result.title : markMatches(result.bookTitle ?? "", query);
	const byline =
		result.kind === "book"
			? result.sub
			: result.kind === "glossary"
				? markMatches(result.bookTitle ?? "All books", query)
				: null;
	const body = result.passage ?? (result.detail ? markMatches(result.detail, query) : null);
	return (
		<section aria-label="Preview" data-testid="search-preview" className={cn(CARD, CARD_BODY)}>
			<p className="m-0 flex items-center gap-2 text-muted-foreground text-xs">
				<Icon aria-hidden="true" className="size-4" />
				{KIND_LABEL[result.kind]}
				{result.date ? <span>· {formatRelative(result.date)}</span> : null}
			</p>
			<div className="flex flex-col gap-1">
				<h2 className={SECTION_TITLE}>
					<MarkedText value={heading} />
				</h2>
				{result.char !== undefined && result.bookId !== null ? (
					<p className="m-0 text-muted-foreground text-sm">
						<TextHitPlace bookId={result.bookId} char={result.char} />
					</p>
				) : (
					byline && (
						<p className="m-0 text-muted-foreground text-sm">
							<MarkedText value={byline} />
						</p>
					)
				)}
			</div>
			{body && (
				<p className="m-0 max-h-80 overflow-y-auto whitespace-pre-wrap text-foreground text-sm">
					<MarkedText value={body} />
				</p>
			)}
			<Button className="self-start" onClick={() => onOpen(result)}>
				{openLabel(result)}
			</Button>
		</section>
	);
}
