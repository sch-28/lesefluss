import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
import { SearchField } from "@lesefluss/ui/search-field";
import { cn } from "@lesefluss/ui/utils";
import { CircleHelp, Search } from "lucide-react";
import type React from "react";
import { useId, useMemo, useState } from "react";
import { chipsOf, type LibraryFilter, removeValue, setWordRange } from "./filter-model";
import type { FacetOptions } from "./filter-picker";
import { commitQuery, pickSuggestion, type Suggestion, suggestionsFor } from "./query-syntax";

type Props = {
	value: string;
	onValueChange: (value: string) => void;
	filter: LibraryFilter;
	onFilterChange: (filter: LibraryFilter) => void;
	options: FacetOptions;
	/** Esc with no suggestions showing: the field is the focus, so the library's Esc cannot see it. */
	onEscape?: () => void;
	inputRef?: React.Ref<HTMLInputElement>;
	/** Offers the typed text as the list's first row, which searches the whole library. */
	onSearchEverywhere?: (query: string) => void;
};

type Row = { type: "everywhere"; query: string } | { type: "suggestion"; suggestion: Suggestion };

const SYNTAX_HELP: [string, string][] = [
	["tag:scifi", "books with that tag"],
	["status:reading", "want, reading, finished or dropped"],
	["author:le guin", "by that author"],
	["series:dune", "in that series"],
	["in:favourites", "in that collection"],
	["rating:>=4", "rated 4 stars or more"],
	["words:<50k", "shorter than 50,000 words"],
];

const SyntaxHelp: React.FC = () => (
	<Popover>
		<PopoverTrigger asChild>
			<button
				type="button"
				aria-label="Search help"
				title="Search help"
				className="relative flex size-7 items-center justify-center rounded-full text-muted-foreground before:absolute before:-inset-2 before:content-[''] hover:text-foreground"
			>
				<CircleHelp className="size-4" />
			</button>
		</PopoverTrigger>
		<PopoverContent align="end" className="w-72 text-sm">
			<p className="m-0 mb-2 text-muted-foreground">
				Type words to search title and author. A field turns into a filter chip:
			</p>
			<dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
				{SYNTAX_HELP.map(([example, meaning]) => (
					<div key={example} className="contents">
						<dt className="font-mono text-xs leading-5">{example}</dt>
						<dd className="m-0 text-muted-foreground text-xs leading-5">{meaning}</dd>
					</div>
				))}
			</dl>
		</PopoverContent>
	</Popover>
);

/** The chip shown last: Length, else the last facet chip. */
function withoutLastChip(filter: LibraryFilter): LibraryFilter {
	if (filter.words) return setWordRange(filter, null);
	const last = chipsOf(filter).at(-1);
	return last ? removeValue(filter, last.facet, last.value) : filter;
}

/** The library search box: `field:value` tokens turn into chips, the rest searches title and author. */
export const SearchAutocomplete: React.FC<Props> = ({
	value,
	onValueChange,
	filter,
	onFilterChange,
	options,
	onEscape,
	inputRef,
	onSearchEverywhere,
}) => {
	const listId = useId();
	const [active, setActive] = useState(-1);
	const [dismissed, setDismissed] = useState(false);
	const rows = useMemo((): Row[] => {
		if (dismissed) return [];
		const query = value.trim();
		const everywhere: Row[] = onSearchEverywhere && query ? [{ type: "everywhere", query }] : [];
		return [
			...everywhere,
			...suggestionsFor(value, options).map(
				(suggestion): Row => ({ type: "suggestion", suggestion }),
			),
		];
	}, [dismissed, value, options, onSearchEverywhere]);

	const commit = (input: string, all: boolean) => {
		const result = commitQuery(input, filter, options, all);
		if (!result) {
			onValueChange(input);
			return;
		}
		onFilterChange(result.filter);
		onValueChange(result.input);
	};

	const pick = (row: Row) => {
		if (row.type === "everywhere") {
			setActive(-1);
			onSearchEverywhere?.(row.query);
			return;
		}
		const next = pickSuggestion(value, row.suggestion);
		setActive(-1);
		// A field name waits for its value; a value finishes the token.
		if (next.endsWith(":")) onValueChange(next);
		else commit(next, true);
	};

	const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "ArrowDown" && rows.length > 0) {
			e.preventDefault();
			setActive((i) => (i + 1) % rows.length);
		} else if (e.key === "ArrowUp" && rows.length > 0) {
			e.preventDefault();
			setActive((i) => (i <= 0 ? rows.length - 1 : i - 1));
		} else if (e.key === "Enter") {
			e.preventDefault();
			const row = rows[active];
			if (row) pick(row);
			else commit(value, true);
		} else if (e.key === "Backspace" && value === "") {
			const next = withoutLastChip(filter);
			if (next !== filter) onFilterChange(next);
		} else if (e.key === "Escape" && rows.some((r) => r.type === "suggestion")) {
			// A search input clears itself on Esc by default; here Esc only closes the list.
			e.preventDefault();
			e.stopPropagation();
			setDismissed(true);
		} else if (e.key === "Escape" && onEscape) {
			e.preventDefault();
			onEscape();
		}
	};

	return (
		<SearchField
			ref={inputRef}
			value={value}
			className="flow-root"
			placeholder="Search title, author…"
			aria-label="Search library"
			role="combobox"
			aria-expanded={rows.length > 0}
			aria-controls={listId}
			aria-autocomplete="list"
			aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
			onValueChange={(next) => {
				setActive(-1);
				setDismissed(false);
				if (/\s$/.test(next)) commit(next, false);
				else onValueChange(next);
			}}
			onKeyDown={handleKeyDown}
			onBlur={() => setDismissed(true)}
			onFocus={() => setDismissed(false)}
			trailing={<SyntaxHelp />}
		>
			{rows.length > 0 && (
				<div
					id={listId}
					role="listbox"
					aria-label="Suggestions"
					data-testid="search-suggestions"
					className="absolute inset-x-0 top-full z-30 mt-1 flex gap-2 overflow-x-auto rounded-md border border-border bg-popover p-1.5 shadow-md md:flex-col md:gap-0 md:overflow-visible"
				>
					{rows.map((row, i) => (
						<button
							key={row.type === "everywhere" ? "\u0001everywhere" : row.suggestion.insert}
							id={`${listId}-${i}`}
							type="button"
							role="option"
							aria-selected={i === active}
							tabIndex={-1}
							// Keeps focus in the input, so the blur does not close the list first.
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => pick(row)}
							className={cn(
								"flex shrink-0 items-center justify-between gap-3 rounded-full border border-border px-3 py-1 text-left text-sm md:rounded-sm md:border-0 md:px-2",
								i === active ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
							)}
						>
							{row.type === "everywhere" ? (
								<span className="flex min-w-0 items-center gap-2" data-testid="search-everywhere">
									<Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
									<span className="truncate">Search everywhere for "{row.query}"</span>
								</span>
							) : (
								<>
									<span className="truncate">{row.suggestion.label}</span>
									{row.suggestion.detail && (
										<span className="text-muted-foreground text-xs">{row.suggestion.detail}</span>
									)}
								</>
							)}
						</button>
					))}
				</div>
			)}
		</SearchField>
	);
};
