import { Section } from "@/components/section-header";
import type { SearchGroup, SearchKind, SearchResult } from "@/services/search/library-search";
import { KIND_LABEL } from "./kinds";
import { SearchResultRow } from "./search-result-row";

/** Rows each kind shows in the All view before its "Show all". */
export const ALL_VIEW_ROWS = 5;

/** One kind's rows; the library's page virtualises them, a panel lists them plainly. */
export type KindList = (props: {
	items: readonly SearchResult[];
	row: (result: SearchResult) => React.ReactNode;
}) => React.ReactNode;

const countLabel = (g: SearchGroup) => `${g.count}${g.isCapped ? "+" : ""}`;

const PlainList: KindList = ({ items, row }) => (
	<div className="-mx-2 flex flex-col">{items.map(row)}</div>
);

/** The rows on screen, in their order: what Enter in the field opens and the arrows walk. */
export function shownResults(
	groups: readonly SearchGroup[],
	kind: SearchKind | null,
): readonly SearchResult[] {
	const only = kind ? groups.find((g) => g.kind === kind) : undefined;
	return only ? only.items : groups.flatMap((g) => (g.overview ?? g.items).slice(0, ALL_VIEW_ROWS));
}

type Props = {
	groups: readonly SearchGroup[];
	kind: SearchKind | null;
	covers: ReadonlyMap<string, string>;
	selectedId?: string | null;
	onKindChange: (kind: SearchKind) => void;
	onOpen: (result: SearchResult) => void;
	labels?: Record<SearchKind, string>;
	kindList?: KindList;
};

/** The All view: each kind's first rows under its header; one kind: all its rows. */
export function SearchResults({
	groups,
	kind,
	covers,
	selectedId,
	onKindChange,
	onOpen,
	labels = KIND_LABEL,
	kindList: List = PlainList,
}: Props) {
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
	if (only) return <List items={only.items} row={row} />;
	return (
		<div>
			{groups.map((g) => (
				<Section
					key={g.kind}
					title={labels[g.kind]}
					data-testid={`search-group-${g.kind}`}
					aside={
						g.count > ALL_VIEW_ROWS ? (
							<button
								type="button"
								className="-my-2 rounded-md px-2 py-2 font-medium text-primary text-sm hover:bg-muted"
								onClick={() => onKindChange(g.kind)}
							>
								Show all {countLabel(g)}
							</button>
						) : (
							countLabel(g)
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
