import { useRef } from "react";
import { Virtualizer } from "virtua";
import { Section } from "@/components/section-header";
import { useScroller } from "@/pages/library/virtual-book-grid";
import type { SearchGroup, SearchKind, SearchResult } from "@/services/search/library-search";
import { KIND_LABEL } from "./kinds";
import { SearchResultRow } from "./search-result-row";

/** Rows each kind shows in the All view before its "Show all". */
export const ALL_VIEW_ROWS = 5;
const ROW_PX = 52;

type Props = {
	groups: readonly SearchGroup[];
	kind: SearchKind | null;
	covers: ReadonlyMap<string, string>;
	selectedId?: string | null;
	onKindChange: (kind: SearchKind) => void;
	onOpen: (result: SearchResult) => void;
};

/** The All view: each kind's first rows under its header; one kind: all its rows, virtualised. */
export function SearchResults({ groups, kind, covers, selectedId, onKindChange, onOpen }: Props) {
	const row = (result: SearchResult) => (
		<SearchResultRow
			key={`${result.kind}:${result.id}`}
			result={result}
			cover={result.kind === "book" ? covers.get(result.id) : undefined}
			isSelected={selectedId === result.id}
			onOpen={onOpen}
		/>
	);
	const only = kind ? groups.find((g) => g.kind === kind) : undefined;
	if (only) return <KindList items={only.items} row={row} />;
	return (
		<div>
			{groups.map((g) => (
				<Section
					key={g.kind}
					title={KIND_LABEL[g.kind]}
					data-testid={`search-group-${g.kind}`}
					aside={
						g.count > ALL_VIEW_ROWS ? (
							<button
								type="button"
								className="-my-2 rounded-md px-2 py-2 font-medium text-primary text-sm hover:bg-muted"
								onClick={() => onKindChange(g.kind)}
							>
								Show all {g.count}
							</button>
						) : (
							g.count
						)
					}
				>
					<div className="-mx-2 flex flex-col">
						{(g.overview ?? g.items).slice(0, ALL_VIEW_ROWS).map(row)}
					</div>
				</Section>
			))}
		</div>
	);
}

function KindList({
	items,
	row,
}: {
	items: readonly SearchResult[];
	row: (result: SearchResult) => React.ReactNode;
}) {
	const anchor = useRef<HTMLDivElement>(null);
	const { scrollRef, startMargin } = useScroller(anchor);
	return (
		<div ref={anchor} className="-mx-2">
			<Virtualizer scrollRef={scrollRef} startMargin={startMargin} itemSize={ROW_PX}>
				{items.map(row)}
			</Virtualizer>
		</div>
	);
}
