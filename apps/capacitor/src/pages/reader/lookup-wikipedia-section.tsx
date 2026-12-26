import { cn } from "@lesefluss/ui/utils";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { NOTICE_ACTION_CLASS } from "../../components/notice-bar";
import { Section } from "../../components/section-header";
import { fetchWikipediaSummary, type WikipediaSummary } from "../../services/wikipedia/client";
import { wikipediaKeys } from "../../services/wikipedia/query-keys";
import { openLink } from "../../utils/open-link";
import { lookupErrorText } from "./lookup-text";

const LINK_CLASS = cn(NOTICE_ACTION_CLASS, "self-start text-sm");
const NOTE_CLASS = "m-0 text-muted-foreground";

export function useWikipediaSummary(text: string, edition: string, enabled: boolean) {
	return useQuery({
		queryKey: wikipediaKeys.summary(text, edition),
		queryFn: ({ signal }) => fetchWikipediaSummary({ text, edition, signal }),
		staleTime: Number.POSITIVE_INFINITY,
		enabled,
		// Offline, the default mode would pause the query on a spinner instead of saying so.
		networkMode: "always",
	});
}

/** The summary of the article titled like the looked-up text; searching Wikipedia is the drawer's action row. */
export function WikipediaSection({
	edition,
	query: { data, isPending, isError },
}: {
	edition: string;
	query: UseQueryResult<WikipediaSummary>;
}) {
	const article = data?.kind === "article" || data?.kind === "ambiguous" ? data : null;

	return (
		<Section title="Wikipedia" data-testid="lookup-wikipedia">
			{/* The box fits the clamped summary and its link row, so no answer changes its height. */}
			<div className="flex min-h-[calc(5lh+0.5rem)] flex-col gap-2 text-sm">
				{isPending && (
					<div className="flex h-[4lh] items-center justify-center">
						<Loader2 className="size-5 animate-spin text-muted-foreground" />
					</div>
				)}
				{isError && <p className={NOTE_CLASS}>{lookupErrorText("Wikipedia")}</p>}
				{data?.kind === "ambiguous" && (
					<p className={NOTE_CLASS}>&ldquo;{data.title}&rdquo; has several meanings.</p>
				)}
				{data?.kind === "article" && (
					<p className="m-0 line-clamp-4 text-foreground" lang={edition}>
						{data.extract}
					</p>
				)}
				{article && (
					<div className="flex h-[1lh] items-baseline gap-2" data-testid="lookup-wikipedia-link">
						<button type="button" className={LINK_CLASS} onClick={() => openLink(article.url)}>
							{article.kind === "ambiguous" ? "See the meanings on Wikipedia" : "Read on Wikipedia"}
						</button>
						{/* Article text is CC BY-SA, which asks for the source and licence beside it. */}
						{article.kind === "article" && (
							<span className="text-2xs text-muted-foreground">CC BY-SA 4.0</span>
						)}
					</div>
				)}
			</div>
		</Section>
	);
}
