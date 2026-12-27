import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { formatCount } from "@/utils/format-number";
import type { SearchHitNav } from "./use-search-hits";

/** The hit on screen among the search's matches, with the way to the next and out. */
export function SearchHitBar({ nav }: { nav: SearchHitNav }) {
	const { hits } = nav;
	if (!hits) return null;
	return (
		<div
			className="mx-auto flex w-full max-w-[var(--reader-column,700px)] items-center gap-2 bg-background px-4 pt-2"
			role="toolbar"
			aria-label="Search hits"
			data-toast-clear
		>
			<span className="flex-1 text-muted-foreground text-sm" role="status">
				Hit {formatCount(hits.index + 1)} of {formatCount(hits.spans.length)}
				{hits.all && "+"}
			</span>
			<IconButton aria-label="Previous hit" title="Previous hit" onClick={() => nav.step(-1)}>
				<ChevronUp />
			</IconButton>
			<IconButton aria-label="Next hit" title="Next hit" onClick={() => nav.step(1)}>
				<ChevronDown />
			</IconButton>
			<IconButton aria-label="Close search" title="Close search" onClick={nav.close}>
				<X />
			</IconButton>
		</div>
	);
}
