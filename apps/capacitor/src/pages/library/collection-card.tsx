import { cn } from "@lesefluss/ui/utils";
import { Layers } from "lucide-react";
import type React from "react";
import { useId } from "react";
import { CARD_TITLE } from "@/components/card";
import CoverImage from "../../components/cover-image";
import { TintedCover } from "../../components/tinted-cover";
import type { Book } from "../../services/db/schema";
import { bookCount } from "./bulk-summary";
import type { CardSurface } from "./card-fields";
import CardMoreButton from "./card-more-button";
import { useLongPress } from "./use-long-press";

type Props = {
	name: string;
	/** "from Anna" on a copy of a friend's list. */
	owner?: string;
	/** Its books in the library, in the collection's order; the first three make the stacked covers. */
	books: readonly Book[];
	finished: number;
	covers: ReadonlyMap<string, string>;
	/** The collection's own picture; replaces the stacked covers. */
	picture?: string | null;
	surface: CardSurface;
	onOpen: () => void;
	onMenu: () => void;
};

/** A card collection in the library: one card for all its books, opening the collection page. */
const CollectionCard: React.FC<Props> = ({
	name,
	owner,
	books,
	finished,
	covers,
	picture = null,
	surface,
	onOpen,
	onMenu,
}) => {
	const handlers = useLongPress({ onTap: onOpen, onMenu });
	const id = useId();
	const detailsId = `${id}-details`;
	const isGrid = surface === "grid";
	// The grid's cover badge already says how many books it holds.
	const details = [
		isGrid ? null : bookCount(books.length),
		`${finished} / ${books.length} read`,
		owner,
	]
		.filter(Boolean)
		.join(" · ");
	const stack = picture ? [] : books.slice(0, 3);

	return (
		<div className="group relative">
			<button
				type="button"
				data-testid="library-collection-card"
				aria-label={`${name}, collection`}
				aria-describedby={detailsId}
				className={cn(
					"flex w-full cursor-pointer select-none rounded-sm border-0 bg-transparent p-0 text-left text-foreground outline-none [-webkit-touch-callout:none] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:opacity-70",
					isGrid ? "flex-col" : "min-h-16 items-center gap-3 border-border border-b py-1",
				)}
				{...handlers}
			>
				<div className={cn("relative shrink-0", isGrid ? "aspect-2/3 w-full" : "h-15 w-10")}>
					{/* Offset layers behind the first cover say "several books" at a glance. */}
					{stack
						.slice(1)
						.reverse()
						.map((book, i) => (
							<div
								key={book.id}
								aria-hidden
								className={cn(
									"absolute inset-0 overflow-hidden rounded-sm border border-border bg-muted",
									i === stack.length - 2
										? "translate-x-1 -translate-y-1"
										: "translate-x-2 -translate-y-2",
								)}
							>
								<CoverImage
									src={covers.get(book.id) ?? null}
									alt=""
									fallback={<TintedCover title={book.title} />}
								/>
							</div>
						))}
					<div className="absolute inset-0 overflow-hidden rounded-sm border border-border bg-muted">
						<CoverImage
							src={picture ?? (stack[0] ? (covers.get(stack[0].id) ?? null) : null)}
							alt=""
							fallback={<TintedCover title={stack[0]?.title ?? name} />}
						/>
						{isGrid && (
							<span className="absolute right-1.5 bottom-1.5 flex items-center gap-1 rounded-sm bg-background/85 px-1.5 py-0.5 font-semibold text-2xs text-foreground tabular-nums">
								<Layers className="size-3" aria-hidden />
								{books.length}
							</span>
						)}
					</div>
				</div>
				<div className={isGrid ? "px-0.5 pt-2" : "min-w-0 flex-1"}>
					<div className={isGrid ? CARD_TITLE : "truncate font-medium text-sm leading-5"}>
						{name}
					</div>
					<div id={detailsId} className="truncate text-muted-foreground text-xs">
						{details}
					</div>
				</div>
			</button>
			<CardMoreButton
				title={name}
				onMenu={onMenu}
				className={
					isGrid ? "absolute top-1.5 right-1.5" : "absolute top-1/2 right-0 -translate-y-1/2"
				}
			/>
		</div>
	);
};

export default CollectionCard;
