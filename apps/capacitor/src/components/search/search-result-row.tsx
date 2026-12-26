import { cn } from "@lesefluss/ui/utils";
import CoverImage from "@/components/cover-image";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { TintedCover } from "@/components/tinted-cover";
import type { SearchResult } from "@/services/search/library-search";
import { formatRelative } from "@/utils/date-utils";
import { KIND_ICON } from "./kinds";
import { MarkedText } from "./marked-text";
import { TextHitPlace } from "./text-hit-place";

type Props = {
	result: SearchResult;
	cover: string | undefined;
	isSelected?: boolean;
	onOpen: (result: SearchResult) => void;
};

/** One hit: a book shows its cover, any other kind its glyph and the book it belongs to. */
export function SearchResultRow({ result, cover, isSelected = false, onOpen }: Props) {
	const Icon = KIND_ICON[result.kind];
	const isBook = result.kind === "book";
	const lookup =
		result.place === undefined && result.char !== undefined && result.bookId !== null
			? { bookId: result.bookId, char: result.char }
			: null;
	// A library text hit names its book on the sub line, so the snippet gets the row's whole width
	// and its match stays visible on a phone.
	const place =
		isBook || lookup
			? null
			: (result.place ?? result.bookTitle ?? (result.kind === "glossary" ? "All books" : null));
	return (
		<button
			type="button"
			data-testid="search-result"
			data-kind={result.kind}
			aria-current={isSelected || undefined}
			onClick={() => onOpen(result)}
			className={cn(
				LIST_ROW,
				"w-full rounded-md px-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50",
				isSelected && "bg-muted",
			)}
		>
			{isBook ? (
				<span className="h-7 w-5 shrink-0 overflow-hidden rounded-sm border border-border bg-muted">
					<CoverImage
						src={cover}
						alt={result.title.text}
						fallback={<TintedCover title={result.title.text} compact />}
					/>
				</span>
			) : (
				<Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
			)}
			<span className="flex min-w-0 flex-1 flex-col">
				<span className={cn(LIST_ROW_LABEL, result.kind === "text" ? "line-clamp-2" : "truncate")}>
					<MarkedText value={result.title} />
				</span>
				{lookup ? (
					<span className={cn(LIST_ROW_SUB, "flex min-w-0")}>
						<TextHitPlace
							bookId={lookup.bookId}
							char={lookup.char}
							more={result.more}
							book={result.bookTitle}
						/>
					</span>
				) : (
					result.sub && (
						<span className={cn(LIST_ROW_SUB, "truncate")}>
							<MarkedText value={result.sub} />
						</span>
					)
				)}
			</span>
			{place ? (
				<span className={cn(LIST_ROW_SUB, "max-w-[40%] shrink-0 truncate")}>{place}</span>
			) : (
				result.date !== null &&
				result.date > 0 && (
					<span className={cn(LIST_ROW_SUB, "shrink-0")}>{formatRelative(result.date)}</span>
				)
			)}
		</button>
	);
}
