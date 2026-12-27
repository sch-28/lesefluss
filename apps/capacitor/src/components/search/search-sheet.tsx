import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { SearchField } from "@lesefluss/ui/search-field";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useDesktopOverlay } from "@/hooks/use-media-query";
import type { SearchGroup, SearchKind, SearchResult } from "@/services/search/library-search";
import { QUERY_MAX } from "@/services/search/marked";
import { SearchKindChips } from "./search-kind-chips";
import { SearchResults, shownResults } from "./search-results";

const NO_COVERS: ReadonlyMap<string, string> = new Map();

type Props = {
	isOpen: boolean;
	onClose: () => void;
	/** For screen readers: what this search looks through. */
	description: string;
	fieldLabel: string;
	placeholder: string;
	emptyHint: string;
	query: string;
	onQueryChange: (query: string) => void;
	groups: readonly SearchGroup[];
	/** The chosen kind; a kind without hits shows All, or the only kind there is. */
	kind: SearchKind | null;
	onKindChange: (kind: SearchKind | null) => void;
	labels: Record<SearchKind, string>;
	onOpen: (result: SearchResult) => void;
	/** Shown in place of the hint and results while there is nothing to search. */
	status?: string | null;
	/** Above the results, e.g. a way to the hit nearest the place on screen. */
	lead?: React.ReactNode;
	/** Under the results, e.g. the way to more of them. */
	note?: React.ReactNode;
	/** Where focus goes when it closes; the default is the element focused before it opened. */
	onCloseAutoFocus?: (event: Event) => void;
};

/**
 * A search over one scope with the library search's field, chips and rows: a sheet
 * from the bottom on touch, a panel at the right beside the page with a mouse.
 */
export function SearchSheet(props: Props) {
	const { isOpen, onClose, query, groups, kind } = props;
	const isSidePanel = useDesktopOverlay();
	const inputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		if (!isOpen) return;
		// Later than the drawer's mount animation, which would take the focus back.
		const t = setTimeout(() => inputRef.current?.focus(), 100);
		return () => clearTimeout(t);
	}, [isOpen]);

	const hasQuery = query.trim() !== "";
	const only = groups.length === 1 ? groups[0].kind : null;
	const shownKind = kind && groups.some((g) => g.kind === kind) ? kind : only;

	return (
		<Drawer
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			{...(isSidePanel ? { direction: "right" as const } : {})}
		>
			<DrawerContent
				onCloseAutoFocus={props.onCloseAutoFocus}
				data-testid="search-sheet"
				className="h-full md:data-[vaul-drawer-direction=right]:max-w-md"
			>
				<DrawerHeader className="flex-row items-center gap-2 pr-1 pb-2">
					<DrawerTitle className="min-w-0 flex-1">Search</DrawerTitle>
					<DrawerDescription className="sr-only">{props.description}</DrawerDescription>
					<Button variant="ghost" size="icon" onClick={onClose} aria-label="Close" title="Close">
						<X />
					</Button>
				</DrawerHeader>
				{/* pt-1: the column clips, and the focus ring reaches 3px above the field. */}
				<div className="flex flex-col gap-3 px-4 pt-1 pb-3">
					<SearchField
						ref={inputRef}
						aria-label={props.fieldLabel}
						placeholder={props.placeholder}
						value={query}
						onKeyDown={(e) => {
							if (e.key !== "Enter" || e.nativeEvent.isComposing || props.status || !hasQuery)
								return;
							const [first] = shownResults(groups, shownKind);
							if (first) props.onOpen(first);
						}}
						onValueChange={(v) => props.onQueryChange(v.slice(0, QUERY_MAX))}
						maxLength={QUERY_MAX}
						autoComplete="off"
						autoCorrect="off"
						autoCapitalize="off"
						spellCheck={false}
					/>
					{!props.status && hasQuery && groups.length > 0 && (
						<SearchKindChips
							groups={groups}
							kind={shownKind}
							onKindChange={props.onKindChange}
							labels={props.labels}
							hasAll={!only}
						/>
					)}
				</div>
				<div className="flex-1 overflow-y-auto px-4 pb-6">
					{props.status || !hasQuery ? (
						<p className="m-0 py-8 text-center text-muted-foreground text-sm">
							{props.status || props.emptyHint}
						</p>
					) : groups.length === 0 ? (
						<p className="m-0 py-8 text-center text-muted-foreground text-sm">No results</p>
					) : (
						<>
							{props.lead}
							<SearchResults
								groups={groups}
								kind={shownKind}
								covers={NO_COVERS}
								onKindChange={props.onKindChange}
								onOpen={props.onOpen}
								labels={props.labels}
							/>
							{props.note}
						</>
					)}
				</div>
			</DrawerContent>
		</Drawer>
	);
}
