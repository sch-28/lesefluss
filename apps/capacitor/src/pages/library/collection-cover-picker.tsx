import { cn } from "@lesefluss/ui/utils";
import { ImageUp, Layers, Loader2 } from "lucide-react";
import type React from "react";
import { useId, useRef, useState } from "react";
import CoverImage from "../../components/cover-image";
import {
	COLLECTION_COVER_ACCEPT,
	prepareCollectionCoverImage,
} from "../../services/covers/collection-cover-image";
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
export const CollectionCoverPicker: React.FC<Props> = ({ value, onChange, books, covers }) => {
	const fileInput = useRef<HTMLInputElement>(null);
	const errorId = useId();
	const [error, setError] = useState<string | null>(null);
	const [isReading, setReading] = useState(false);

	const pickFile = async (file: File | undefined) => {
		if (!file) return;
		setReading(true);
		setError(null);
		try {
			const result = await prepareCollectionCoverImage(file);
			if (result.ok) onChange({ kind: "image", image: result.image });
			else setError(result.reason);
		} finally {
			setReading(false);
		}
	};

	return (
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
				<button
					type="button"
					aria-pressed={value?.kind === "image"}
					aria-label={value?.kind === "image" ? "Your image, tap to replace" : "Upload an image"}
					className={cn(TILE, value?.kind === "image" && PICKED)}
					aria-describedby={error ? errorId : undefined}
					disabled={isReading}
					onClick={() => fileInput.current?.click()}
				>
					{value?.kind === "image" ? (
						<CoverImage src={value.image} alt="" fallback={null} />
					) : isReading ? (
						<Loader2 className="size-5 animate-spin" />
					) : (
						<ImageUp className="size-5" />
					)}
				</button>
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
			<input
				ref={fileInput}
				type="file"
				accept={COLLECTION_COVER_ACCEPT}
				className="hidden"
				data-testid="collection-cover-file"
				onChange={(e) => {
					void pickFile(e.target.files?.[0]);
					e.target.value = "";
				}}
			/>
			<p
				id={errorId}
				className={cn("m-0 text-xs", error ? "text-destructive" : "text-muted-foreground")}
			>
				{error ?? "A book's cover or your own JPEG, PNG, WebP or GIF; it is resized and synced."}
			</p>
		</div>
	);
};
