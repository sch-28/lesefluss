import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import CoverImage from "@/components/cover-image";
import { TintedCover } from "@/components/tinted-cover";
import { queryHooks } from "@/services/db/hooks";
import type { Book } from "@/services/db/schema";

const COVER_SIZE = { sm: "h-21 w-14 rounded-sm", lg: "h-36 w-24 rounded-md" } as const;

/** A book's cover on the end of the book, from its stored image or tinted from its title. */
export const EndCover: React.FC<{ book: Book; size: keyof typeof COVER_SIZE }> = ({
	book,
	size,
}) => {
	const { data: cover } = queryHooks.useBookCover(book.id);
	return (
		<div
			className={cn(
				"relative flex shrink-0 overflow-hidden border border-border bg-muted shadow-md",
				COVER_SIZE[size],
			)}
		>
			<CoverImage
				src={cover}
				alt=""
				fallback={<TintedCover title={book.title} compact={size === "sm"} />}
			/>
		</div>
	);
};
