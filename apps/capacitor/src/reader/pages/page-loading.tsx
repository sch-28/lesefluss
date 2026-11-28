import { LoaderCircle } from "lucide-react";

/** The spinner over a page view while its first page is measured. */
export function PageLoading({ label = "Loading page" }: { label?: string }) {
	return (
		<div className="absolute inset-0 flex items-center justify-center">
			<LoaderCircle aria-label={label} className="size-8 animate-spin text-muted-foreground" />
		</div>
	);
}
