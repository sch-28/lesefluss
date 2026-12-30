import { FilterChip } from "@lesefluss/ui/filter-chip";
import type { SearchGroup, SearchKind } from "@/services/search/library-search";
import { KIND_LABEL } from "./kinds";

type Props = {
	groups: readonly SearchGroup[];
	kind: SearchKind | null;
	onKindChange: (kind: SearchKind | null) => void;
	labels?: Record<SearchKind, string>;
	/** Off where All would show the same rows as the one kind beside it. */
	hasAll?: boolean;
};

/** All, then one chip per kind that has hits; a kind without hits has no chip. */
export function SearchKindChips({
	groups,
	kind,
	onKindChange,
	labels = KIND_LABEL,
	hasAll = true,
}: Props) {
	const total = groups.reduce((sum, g) => sum + g.count, 0);
	return (
		<div className="flex gap-2 overflow-x-auto">
			{hasAll && (
				<FilterChip
					selected={kind === null}
					count={total}
					isCountCapped={groups.some((g) => g.isCapped)}
					onClick={() => onKindChange(null)}
				>
					All
				</FilterChip>
			)}
			{groups.map((g) => (
				<FilterChip
					key={g.kind}
					selected={kind === g.kind}
					count={g.count}
					isCountCapped={g.isCapped}
					onClick={() => onKindChange(g.kind)}
				>
					{labels[g.kind]}
				</FilterChip>
			))}
		</div>
	);
}
