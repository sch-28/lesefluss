import { PagesUnavailable } from "@/pages/reader/pages-unavailable";
import type { Book } from "@/services/db/schema";
import { pageIndexAt, pageLabel } from "@/services/page-books";

type Props = { book: Book; position: number; pageCount: number; fileMissing: boolean };

export function PagePlaceholder({ book, position, pageCount, fileMissing }: Props) {
	const label = pageLabel(pageIndexAt(position, pageCount), pageCount);
	const shown = fileMissing ? <PagesUnavailable book={book} label={label} /> : <p>{label}</p>;
	return (
		<div
			className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground"
			data-testid="labs-reader-pages"
		>
			{shown}
		</div>
	);
}
