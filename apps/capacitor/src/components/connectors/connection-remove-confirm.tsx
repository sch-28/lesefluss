import { useEffect, useId, useMemo, useState } from "react";
import { bookCount, bulkSummary } from "@/pages/library/bulk-summary";
import { type Connection, connectionBooks } from "@/services/connectors/connections";
import { queryHooks } from "@/services/db/hooks";
import { queries } from "@/services/db/queries";
import { ConfirmDialog } from "../confirm-dialog";
import { toast } from "../toast";

const NONE = { fromIt: [], notDownloaded: [] };

export function connectionRemoveText(fromIt: number, notDownloaded: number): string {
	const lead =
		"Its keys are deleted from this device and it is removed from your other devices. Nothing in your storage changes.";
	if (fromIt === 0) return lead;
	const kept = fromIt - notDownloaded;
	const books =
		notDownloaded === 0
			? `${bookCount(fromIt)} in your library came from it; they are downloaded and stay.`
			: kept === 0
				? `${bookCount(fromIt)} in your library came from it, none downloaded: they can't open without it.`
				: `${bookCount(fromIt)} in your library came from it. ${kept} downloaded ${kept === 1 ? "stays" : "stay"}; ${notDownloaded} can't open without it.`;
	return `${lead} ${books}`;
}

/**
 * Removing a connection books stream from: the confirm counts them and, by
 * default, removes those with no copy here the way a book delete does.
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
	const [withBooks, setWithBooks] = useState(true);
	const id = connection?.id;
	useEffect(() => {
		if (id) setWithBooks(true);
	}, [id]);

	const { fromIt, notDownloaded } = useMemo(
		() => (connection ? connectionBooks(connection, books?.books ?? []) : NONE),
		[connection, books],
	);

	const confirm = () => {
		if (!connection) return;
		const label = connection.label;
		const picked = new Set(withBooks ? notDownloaded.map((b) => b.id) : []);
		onClose();
		remove.mutate(connection.id, {
			onSuccess: async () => {
				// Read again: a download that landed since the click keeps its book.
				const doomed =
					picked.size === 0
						? []
						: connectionBooks(connection, await queries.getBooks()).notDownloaded.filter((b) =>
								picked.has(b.id),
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
			description={connectionRemoveText(fromIt.length, notDownloaded.length)}
			confirmLabel="Remove"
			destructive
			onConfirm={confirm}
		>
			{notDownloaded.length > 0 && (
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
					Remove the {bookCount(notDownloaded.length)} not downloaded here, on every device
				</label>
			)}
		</ConfirmDialog>
	);
}
