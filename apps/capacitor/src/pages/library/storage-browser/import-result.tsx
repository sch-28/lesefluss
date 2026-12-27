import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { useNavigate } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, Library } from "lucide-react";
import { LIST_CARD } from "@/components/card";
import { EmptyState } from "@/components/empty-state";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { Section } from "@/components/section-header";
import { queryHooks } from "@/services/db/hooks";
import { isCardCollection } from "@/services/db/queries/collections";
import type { ImportSummary } from "./use-storage-browser";

const books = (n: number) => `${n} ${n === 1 ? "book" : "books"}`;
const files = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;

/** The result's headline and line, worded so 0 added, all failed and all duplicates never contradict. */
export function summaryText(summary: ImportSummary): {
	title: string;
	line: string;
	tone: "done" | "same" | "failed";
} {
	const { imported, alreadyHad, failures, cancelled } = summary;
	const notes = [
		!summary.joined &&
			alreadyHad > 0 &&
			(imported > 0 || failures.length > 0) &&
			`${alreadyHad} ${alreadyHad === 1 ? "was" : "were"} already in your library.`,
		failures.length > 0 && `${files(failures.length)} couldn't be imported.`,
		cancelled &&
			"Stopped after the file that was in progress. Start the import again to add the rest; books already added are skipped.",
	].filter((s): s is string => typeof s === "string");

	const joined = imported + alreadyHad;
	if (summary.joined && summary.collectionId && joined > 0) {
		return {
			title: `Added ${books(joined)}`,
			line: [
				joined === 1 ? "It's in this collection now." : "They're in this collection now.",
				...notes,
			].join(" "),
			tone: "done",
		};
	}
	if (imported > 0) {
		return {
			title: `Added ${books(imported)}`,
			line: notes.join(" ") || "They're in your library now.",
			tone: "done",
		};
	}
	if (alreadyHad > 0 && failures.length === 0) {
		return {
			title: "Already in your library",
			line: [
				alreadyHad === 1
					? "That book was there already, so nothing was added twice."
					: `All ${alreadyHad} were there already, so nothing was added twice.`,
				...notes,
			].join(" "),
			tone: "same",
		};
	}
	return {
		title: "No books added",
		line: notes.join(" ") || "Nothing was imported.",
		tone: failures.length > 0 ? "failed" : "same",
	};
}

const ICONS = { done: CheckCircle2, same: Library, failed: AlertTriangle } as const;

/** Where an import's collection opens: a card collection is its own page, a shelf filters the library.
 *  Before the collections refetch it is not cached yet; a new folder collection is a card. */
function useOpenCollection(collectionId: string | null, replace: boolean) {
	const navigate = useNavigate();
	const { data: collections } = queryHooks.useCollections();
	if (!collectionId) return null;
	const collection = collections?.find((c) => c.id === collectionId);
	return () =>
		!collection || isCardCollection(collection)
			? navigate({ to: "/tabs/library/collections/$id", params: { id: collectionId }, replace })
			: navigate({ to: "/tabs/library", search: { collection: collectionId }, replace });
}

export function ImportResult({ summary, onDone }: { summary: ImportSummary; onDone: () => void }) {
	const { title, line, tone } = summaryText(summary);
	// Opened from that collection, the browser's own entry gives way to it, so back leaves the collection.
	const openCollection = useOpenCollection(summary.collectionId, !!summary.joined);
	const hasFailures = summary.failures.length > 0;
	return (
		<div data-testid="storage-summary">
			<EmptyState
				icon={ICONS[tone]}
				title={title}
				page={!hasFailures}
				className={cn(hasFailures && "mt-0 pt-6")}
				role="status"
				action={
					<div className="flex flex-wrap justify-center gap-2">
						{openCollection && (
							<Button
								onClick={() => {
									onDone();
									openCollection();
								}}
							>
								Open collection
							</Button>
						)}
						<Button variant={openCollection ? "outline" : "default"} onClick={onDone}>
							Done
						</Button>
					</div>
				}
			>
				{line}
			</EmptyState>
			{hasFailures && (
				<Section
					title="Couldn't be imported"
					aside={summary.failures.length}
					className="px-4"
					data-testid="storage-failures"
				>
					<ul className={cn(LIST_CARD, "m-0 list-none p-0")}>
						{summary.failures.map((failure) => (
							<li key={failure.file.key} className={LIST_ROW}>
								<div className="min-w-0 flex-1">
									<div className={cn("break-words", LIST_ROW_LABEL)}>{failure.file.name}</div>
									<div className={LIST_ROW_SUB}>{failure.reason}</div>
								</div>
							</li>
						))}
					</ul>
				</Section>
			)}
		</div>
	);
}
