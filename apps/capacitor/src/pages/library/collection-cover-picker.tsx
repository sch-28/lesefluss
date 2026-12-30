import { cn } from "@lesefluss/ui/utils";
import { Layers } from "lucide-react";
import type React from "react";
import CoverImage from "../../components/cover-image";
import { ImagePickControls } from "../../components/image-pick-controls";
import { prepareCollectionCoverImage } from "../../services/covers/collection-cover-image";
import type { CollectionCover } from "../../services/db/queries/collections";
import type { Book } from "../../services/db/schema";

type Props = {
	value: CollectionCover | null;
	onChange: (cover: CollectionCover | null) => void;
	/** The members that have a cover to pick. */
	books: readonly Book[];
	covers: ReadonlyMap<string, string>;
};

const TILE =
	"relative flex aspect-2/3 w-16 shrink-0 items-center justify-center overflow-hidden rounded-sm border border-border bg-muted p-0 text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";
const PICKED = "ring-2 ring-primary ring-offset-2 ring-offset-background";

/** The collection's picture: the default fan, a member's cover, or an uploaded image. */
export const CollectionCoverPicker: React.FC<Props> = ({ value, onChange, books, covers }) => (
	<div className="flex flex-col gap-2">
		<span className="font-medium text-sm">Picture</span>
		<div
			className="-mx-1 flex gap-2 overflow-x-auto px-1 py-2"
			data-testid="collection-cover-picker"
		>
			<button
				type="button"
				aria-pressed={value === null}
				aria-label="Covers of the first books"
				className={cn(TILE, value === null && PICKED)}
				onClick={() => onChange(null)}
			>
				<Layers className="size-5" />
			</button>
			{value?.kind === "image" && (
				<div role="img" aria-label="Your picture" className={cn(TILE, PICKED)}>
					<CoverImage src={value.image} alt="" fallback={null} />
				</div>
			)}
			{books.map((book) => (
				<button
					key={book.id}
					type="button"
					aria-pressed={value?.kind === "book" && value.bookId === book.id}
					aria-label={`Cover of ${book.title}`}
					className={cn(TILE, value?.kind === "book" && value.bookId === book.id && PICKED)}
					onClick={() => onChange({ kind: "book", bookId: book.id })}
				>
					<CoverImage src={covers.get(book.id) ?? null} alt="" />
				</button>
			))}
		</div>
		<ImagePickControls
			pickLabel={value?.kind === "image" ? "Change picture" : "Add picture"}
			fit="resized"
			prepare={prepareCollectionCoverImage}
			onPick={(image) => onChange(image === null ? null : { kind: "image", image })}
			testId="collection-cover-file"
		/>
	</div>
);
