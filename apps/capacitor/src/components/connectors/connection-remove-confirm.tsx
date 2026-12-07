import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useMemo, useState } from "react";
import { bookCount, bulkSummary } from "@/pages/library/bulk-summary";
import { type Connection, connectionBooks } from "@/services/connectors/connections";
import { queryHooks } from "@/services/db/hooks";
import { collectionKeys } from "@/services/db/hooks/query-keys";
import { queries } from "@/services/db/queries";
import { ConfirmDialog } from "../confirm-dialog";
import { toast } from "../toast";

const NONE = { fromIt: [], notDownloaded: [], copies: [] };
const NO_PLACES: ReadonlySet<string> = new Set();

export type RemoveCounts = {
	fromIt: number;
	notDownloaded: number;
	/** Not downloaded, but holding a place in a list: they stay. */
	inLists: number;
	copies: number;
};

export function connectionRemoveText({
	fromIt,
	notDownloaded,
	inLists,
	copies,
}: RemoveCounts): string {
	const lead =
		"Its keys are deleted from this device and it is removed from your other devices. Nothing in your storage changes.";
	const kept = fromIt - notDownloaded;
	const books =
		fromIt === 0
			? ""
			: notDownloaded === 0
				? ` ${bookCount(fromIt)} in your library came from it; they are downloaded and stay.`
				: kept === 0
					? ` ${bookCount(fromIt)} in your library came from it, none downloaded: they can't open without it.`
					: ` ${bookCount(fromIt)} in your library came from it. ${kept} downloaded ${kept === 1 ? "stays" : "stay"}; ${notDownloaded} can't open without it.`;
	const lists =
		inLists === 0
			? ""
			: ` ${inLists} not downloaded ${inLists === 1 ? "is" : "are"} in a list and ${inLists === 1 ? "stays" : "stay"} in it.`;
	const removable = notDownloaded - inLists;
	const stay =
		removable === 0
			? ""
			: ` ${removable === notDownloaded ? "They stay" : `The other ${removable} ${removable === 1 ? "stays" : "stay"}`} in your library unless you tick the box below.`;
	const shared =
		copies === 0
			? ""
			: ` ${bookCount(copies)} you read with friends ${copies === 1 ? "stays" : "stay"} and ${copies === 1 ? "needs" : "need"} access again.`;
	return `${lead}${books}${lists}${stay}${shared}`;
}

/**
 * Removing a connection books stream from: the confirm counts them and, only
 * when the user ticks it, removes those with no copy here the way a book delete does.
 */
export function ConnectionRemoveConfirm({
	connection,
	onClose,
}: {
	connection: Connection | null;
	onClose: () => void;
}) {
	const checkboxId = useId();
	const remove = queryHooks.useRemoveConnection();
	const bulk = queryHooks.useBulkBookActions();
	const { data: books } = queryHooks.useBooks({ enabled: connection !== null });
	const [withBooks, setWithBooks] = useState(false);
	const id = connection?.id;
	useEffect(() => {
		if (id) setWithBooks(false);
	}, [id]);

	const { fromIt, notDownloaded, copies } = useMemo(
		() => (connection ? connectionBooks(connection, books?.books ?? []) : NONE),
		[connection, books],
	);
	const { data: listPlaces = NO_PLACES } = useQuery({
		queryKey: collectionKeys.listPlaces,
		queryFn: queries.getListPlaceBookIds,
		enabled: connection !== null && notDownloaded.length > 0,
		staleTime: 0,
	});
	// Deleting a book that took a list entry's place would take that place out of the list.
	const removable = notDownloaded.filter((b) => !listPlaces.has(b.id));

	const confirm = () => {
		if (!connection) return;
		const label = connection.label;
		const picked = new Set(withBooks ? removable.map((b) => b.id) : []);
		onClose();
		remove.mutate(connection.id, {
			onSuccess: async () => {
				// Read again: a download that landed since the click keeps its book, and a click
				// before the list places loaded must not take a book out of its list.
				const [current, listPlaces] =
					picked.size === 0
						? [[], NO_PLACES]
						: await Promise.all([queries.getBooks(), queries.getListPlaceBookIds()]);
				const doomed = connectionBooks(connection, current).notDownloaded.filter(
					(b) => picked.has(b.id) && !listPlaces.has(b.id),
				);
				if (doomed.length === 0) {
					toast.success(`${label} removed. Your files are untouched.`);
					return;
				}
				const summary = bulkSummary(await bulk.run({ kind: "delete" }, doomed));
				if (summary.hasFailures) toast.error(`${label} removed. ${summary.headline}`);
				else
					toast.success(
						`${label} removed, and ${bookCount(doomed.length)} with it. Your files are untouched.`,
					);
			},
			onError: () => toast.error(`Could not remove ${label}`),
		});
	};

	return (
		<ConfirmDialog
			open={connection !== null}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			title={`Remove ${connection?.label ?? "connection"}?`}
			description={connectionRemoveText({
				fromIt: fromIt.length,
				notDownloaded: notDownloaded.length,
				inLists: notDownloaded.length - removable.length,
				copies: copies.length,
			})}
			confirmLabel="Remove"
			destructive
			onConfirm={confirm}
		>
			{removable.length > 0 && (
				<label
					htmlFor={checkboxId}
					className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
				>
					<input
						id={checkboxId}
						type="checkbox"
						checked={withBooks}
						onChange={(e) => setWithBooks(e.target.checked)}
						className="size-4 shrink-0 accent-destructive"
					/>
					Remove the {bookCount(removable.length)} not downloaded here, on every device
				</label>
			)}
		</ConfirmDialog>
	);
}
