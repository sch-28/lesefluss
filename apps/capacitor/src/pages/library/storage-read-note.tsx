import { Button } from "@lesefluss/ui/button";
import { type ReactNode, useState } from "react";
import { PairDialog } from "@/components/connectors/pair-dialog";
import { shareable } from "@/components/connectors/share-setup";
import { hasStoragePlace } from "@/services/connectors/streamed-book";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import { useServerSharesConnectors } from "@/services/db/hooks/use-server-shares-connectors";
import type { Book } from "@/services/db/schema";

type StorageBook = Pick<
	Book,
	| "id"
	| "title"
	| "positionUnit"
	| "deleted"
	| "sourceConnectorId"
	| "sourcePath"
	| "sourceSha256"
	| "isCopy"
>;

export const NO_FINGERPRINT_BLOCKER =
	"Open it once so Lesefluss knows the file. Then friends can read it with you.";

/** An own storage book friends read from her storage, through a connection shared with them. */
export const isReadFromStorage = (book: StorageBook) => hasStoragePlace(book) && !book.isCopy;

/** Friends' copies are matched to the file by its fingerprint, known once it was read whole. */
export const storageReadBlocker = (book: StorageBook): string | null =>
	isReadFromStorage(book) && !book.sourceSha256 ? NO_FINGERPRINT_BLOCKER : null;

/**
 * The start sheet's note for a book from the host's storage: friends read it
 * from there and need the connection. Her own she can share from here; a
 * received one only its sharer can give.
 */
export function StorageReadNote({
	book,
	fallback = null,
}: {
	book: StorageBook;
	/** Shown when the book's connection is no longer here, so friends can't read it from there. */
	fallback?: ReactNode;
}) {
	const connections = connectorHooks.useConnections().data;
	const serverShares = useServerSharesConnectors();
	const [isSharing, setSharing] = useState(false);
	const row = connections?.find((c) => c.id === book.sourceConnectorId);
	if (!row) return fallback;
	const canShare = serverShares && shareable(connections ?? []).includes(row);
	return (
		<span className="mt-2 block" data-testid="storage-read-note">
			Friends read it from {row.label}.{" "}
			{row.sharedBy
				? `Friends need ${row.sharedByName ?? "the friend who shared it"} to share ${row.label} with them.`
				: `Friends without access need you to share ${row.label} with them.`}
			{canShare && (
				<>
					<Button
						variant="secondary"
						size="sm"
						className="mt-2 flex"
						onClick={() => setSharing(true)}
					>
						Share {row.label}
					</Button>
					<PairDialog
						start={isSharing ? { mode: "share", preselect: row.id } : null}
						connections={connections ?? []}
						onClose={() => setSharing(false)}
					/>
				</>
			)}
		</span>
	);
}
