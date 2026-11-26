import type { PageLinking } from "./use-page-linking";

export function PageLinkingStatus({ linking }: { linking: PageLinking | null }) {
	return (
		<div className="pointer-events-none absolute inset-x-0 top-2 z-10 flex justify-center">
			<p
				role="status"
				data-testid="page-linking"
				className={
					linking
						? "rounded-full bg-background/90 px-3 py-1 text-muted-foreground text-sm shadow-sm ring-1 ring-border"
						: "sr-only"
				}
			>
				{linking &&
					(linking.total > 0
						? `Preparing pages ${linking.done} / ${linking.total}`
						: "Preparing pages")}
			</p>
		</div>
	);
}
