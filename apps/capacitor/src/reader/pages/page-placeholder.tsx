import { PagesUnavailable } from "@/pages/reader/pages-unavailable";
import type { Book } from "@/services/db/schema";
import { pageIndexAt, pageLabel } from "@/services/page-books";
import type { BookFile } from "./pages-file";

type Props = { book: Book; position: number; pageCount: number; file: BookFile };

export function PagePlaceholder({ book, position, pageCount, file: { away } }: Props) {
	const label = pageLabel(pageIndexAt(position, pageCount), pageCount);
	const shown = away ? <PagesUnavailable book={book} label={label} {...away} /> : <p>{label}</p>;
	return (
		<div
			className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground"
			data-testid="reader-pages"
		>
			{shown}
		</div>
	);
}
