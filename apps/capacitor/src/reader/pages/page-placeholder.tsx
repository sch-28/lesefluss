import { pageOfPosition } from "./page-source";

/** Holds the place of the page view (LESE-262.1); it reads no book content. */
export function PagePlaceholder({ position, pageCount }: { position: number; pageCount: number }) {
	return (
		<div
			className="flex min-h-0 flex-1 items-center justify-center text-muted-foreground"
			data-testid="labs-reader-pages"
		>
			Page {Math.min(pageOfPosition(position), pageCount - 1) + 1} of {pageCount}
		</div>
	);
}
