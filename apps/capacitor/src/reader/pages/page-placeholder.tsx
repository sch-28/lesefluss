import { pageIndexAt, pageLabel } from "@/services/page-books";

type Props = { position: number; pageCount: number; fileMissing: boolean };

/** A page book's place while no page is drawn; `fileMissing` says why none will be. */
export function PagePlaceholder({ position, pageCount, fileMissing }: Props) {
	return (
		<div
			className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 text-center text-muted-foreground"
			data-testid="labs-reader-pages"
		>
			<p data-testid="page-placeholder-label">
				{pageLabel(pageIndexAt(position, pageCount), pageCount)}
			</p>
			{fileMissing && <p className="text-sm">The pages need this book's file on this device.</p>}
		</div>
	);
}
