import { Capacitor } from "@capacitor/core";
import { Button } from "@lesefluss/ui/button";
import { useEffect, useState } from "react";
import {
	FINAL_FINGERPRINT_CODES,
	fingerprintConnectionsDown,
	fingerprintsGivenUp,
	prioritiseFingerprints,
} from "@/services/connectors/storage-fingerprint-queue";
import { formatCount } from "@/utils/format-number";

export type UnreadStorageBook = { id: string; title: string; connectorId: string | null };
export type StorageConnection = { id: string; label: string; connectedHere: boolean };

const GIVEN_UP_REASONS: Record<string, (one: boolean) => string> = {
	IMPORT_TOO_LARGE: () => "too large to read from your storage",
	FINGERPRINT_OTHER_FILE: (one) =>
		`another file is at ${one ? "its" : "their"} place in your storage now`,
	SOURCE_NOT_FOUND: (one) => `no longer at ${one ? "its" : "their"} place in your storage`,
	SOURCE_NO_RANGES: (one) => `your storage can't send ${one ? "it" : "them"} in parts`,
};
const otherReason = (one: boolean) => `reading ${one ? "it" : "them"} from your storage failed`;
const NAMED_TITLES = 2;

const books = (n: number) => (n === 1 ? "One book" : `${formatCount(n)} books`);

function titlesOf(group: readonly UnreadStorageBook[]): string {
	const named = group
		.slice(0, NAMED_TITLES)
		.map((b) => `"${b.title}"`)
		.join(", ");
	const rest = group.length - NAMED_TITLES;
	return rest > 0 ? `${named} and ${formatCount(rest)} more` : named;
}

/**
 * Says which of the list's storage books link up for the friend later, which
 * wait on a connection, and which the device gave up on, with why.
 */
export function ShareStorageNotes({
	unread,
	connections,
}: {
	unread: readonly UnreadStorageBook[];
	connections: readonly StorageConnection[];
}) {
	const [givenUp, setGivenUp] = useState<ReadonlyMap<string, string>>(new Map());
	const [down, setDown] = useState<ReadonlySet<string>>(new Set());
	const [retrying, setRetrying] = useState(0);
	const unreadKey = unread.map((b) => b.id).join("\n");
	useEffect(() => {
		setRetrying(0);
		if (!unreadKey) return setGivenUp(new Map());
		let isCurrent = true;
		setDown(fingerprintConnectionsDown());
		fingerprintsGivenUp(unreadKey.split("\n"))
			.then((found) => isCurrent && setGivenUp(new Map(found.map((g) => [g.bookId, g.code]))))
			.catch(() => {});
		return () => {
			isCurrent = false;
		};
	}, [unreadKey]);

	// Only native reads wait for Wi-Fi (the queue's mayRead).
	const onWifi = Capacitor.isNativePlatform() && (
		<>
			{" on "}
			<span className="whitespace-nowrap">Wi-Fi</span>
		</>
	);
	const connectionOf = new Map(connections.map((c) => [c.id, c]));
	const later: UnreadStorageBook[] = [];
	const waiting = new Map<string, { connection: StorageConnection; count: number }>();
	const reasons = new Map<string, UnreadStorageBook[]>();
	for (const book of unread) {
		const code = givenUp.get(book.id);
		if (code) {
			const reason = code in GIVEN_UP_REASONS ? code : "";
			reasons.set(reason, [...(reasons.get(reason) ?? []), book]);
			continue;
		}
		const connection = book.connectorId ? connectionOf.get(book.connectorId) : undefined;
		if (connection && (!connection.connectedHere || down.has(connection.id))) {
			const seen = waiting.get(connection.id);
			waiting.set(connection.id, { connection, count: (seen?.count ?? 0) + 1 });
		} else later.push(book);
	}
	const retryable = unread.filter((b) => {
		const code = givenUp.get(b.id);
		return code !== undefined && !FINAL_FINGERPRINT_CODES.has(code);
	});

	return (
		<>
			{later.length > 0 && (
				<p className="m-0 text-muted-foreground text-sm" data-testid="share-collection-later">
					{later.length === 1
						? "One book from your storage links up for your friend a little later, once this device has read it"
						: `${formatCount(later.length)} books from your storage link up for your friend a little later, once this device has read them`}
					{onWifi}.
				</p>
			)}
			{[...waiting.values()].map(({ connection, count }) => (
				<p
					key={connection.id}
					className="m-0 text-muted-foreground text-sm"
					data-testid="share-collection-waiting"
				>
					{connection.connectedHere
						? `${books(count)} from "${connection.label}" link${count === 1 ? "s" : ""} up for your friend once this device can reach "${connection.label}" again.`
						: `${books(count)} from "${connection.label}" link${count === 1 ? "s" : ""} up for your friend once a device connected to "${connection.label}" has read ${count === 1 ? "it" : "them"}. Not connected here.`}
				</p>
			))}
			{(reasons.size > 0 || retrying > 0) && (
				<div
					className="flex items-start justify-between gap-3"
					data-testid="share-collection-unread"
				>
					<div className="flex min-w-0 flex-col gap-1 text-muted-foreground text-sm">
						{reasons.size > 0 && <p className="m-0">These don't link up for your friend:</p>}
						{[...reasons].map(([code, group]) => (
							<p key={code} className="m-0 break-words">
								{titlesOf(group)}: {(GIVEN_UP_REASONS[code] ?? otherReason)(group.length === 1)}.
							</p>
						))}
						<p className="m-0 empty:hidden" role="status">
							{retrying === 0
								? ""
								: retrying === 1
									? "Reading one book again…"
									: `Reading ${formatCount(retrying)} books again…`}
						</p>
					</div>
					{retryable.length > 0 && (
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								void prioritiseFingerprints(retryable.map((b) => b.id)).catch(() => {});
								const retried = new Set(retryable.map((b) => b.id));
								setGivenUp(new Map([...givenUp].filter(([id]) => !retried.has(id))));
								setRetrying(retried.size);
							}}
						>
							Retry
						</Button>
					)}
				</div>
			)}
		</>
	);
}
