import { LoaderCircle } from "lucide-react";

type Props = { label?: string | null; isSmall?: boolean };

/** The spinner over a page view, a page or a thumbnail not drawn yet; `label` null where the page names itself. */
export function PageLoading({ label = "Loading page", isSmall = false }: Props) {
	const named = label === null ? { "aria-hidden": true } : { "aria-label": label };
	const size = isSmall ? "size-5" : "size-8";
	return (
		<div className="absolute inset-0 flex items-center justify-center" data-testid="page-loading">
			<LoaderCircle {...named} className={`${size} animate-spin text-muted-foreground`} />
		</div>
	);
}
