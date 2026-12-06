import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { KeyRound } from "lucide-react";
import { useState } from "react";
import {
	hasCopyPlace,
	type StorageReach,
	storagePlaceOf,
	storageReachOf,
} from "@/services/connectors/streamed-book";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import { useCopyFileMissing } from "@/services/db/hooks/use-copy-file-missing";
import type { Book } from "@/services/db/schema";
import { useRelationships } from "@/services/social/friends";
import { Modal } from "../modal";
import { PairDialog } from "./pair-dialog";

/** One width for Get access and the actions under it, so the reader's placeholder buttons line up. */
export const PLACEHOLDER_ACTION_WIDTH = "w-60 max-w-full";

/** Why a storage copy can't be read from its owner's storage. */
export type CopyAccess = "needs-access" | "file-missing" | "no-longer-shared";

const COPY_ACCESS: ReadonlySet<StorageReach> = new Set<CopyAccess>([
	"needs-access",
	"file-missing",
	"no-longer-shared",
]);

const copyAccessOf = (reach: StorageReach): CopyAccess | null =>
	COPY_ACCESS.has(reach) ? (reach as CopyAccess) : null;

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Who owns a copy's place and what their connection is called. The server
 * names only the owner's account, so the name comes from her friend list;
 * the label falls back to the owner's storage when the server sends none.
 */
export function useCopyPlaceNames(
	book: Pick<Book, "copyOwnerId" | "copyConnectorLabel">,
	enabled = true,
): { owner: string; label: string } {
	const relationships = useRelationships(enabled && !!book.copyOwnerId);
	const friend = relationships.data?.friends.find((f) => f.userId === book.copyOwnerId);
	const owner = friend?.name || (friend ? `@${friend.handle}` : "a friend");
	return { owner, label: book.copyConnectorLabel || `${owner}'s storage` };
}

function copyAccessText(
	access: CopyAccess,
	{ owner, label }: { owner: string; label: string },
): { title: string; sub: string } {
	switch (access) {
		case "needs-access":
			return { title: `Needs access to ${label}`, sub: `Shared by ${owner}` };
		case "file-missing":
			return {
				title: `File not found in ${label}`,
				sub: `${capitalized(owner)} may have moved or removed it.`,
			};
		case "no-longer-shared":
			return {
				title: "No longer shared",
				sub: "Where this book is kept isn't shared with you any more.",
			};
	}
}

/** A streamed copy has no file here: it reads from its owner's storage. */
const isStreamedCopy = (book: Book) => hasCopyPlace(book) && !book.filePath;

/** A copy's access state from its place and the connections here, without looking at the file. */
function useCopyAccess(book: Book): CopyAccess | null {
	const connections = connectorHooks.useConnections().data;
	return isStreamedCopy(book) ? copyAccessOf(storageReachOf(book, connections)) : null;
}

/** The library card's marker for a copy that can't be read from its owner's storage. */
export function CopyAccessBadge({ book, className }: { book: Book; className?: string }) {
	return hasCopyPlace(book) ? <PlacedCopyBadge book={book} className={className} /> : null;
}

function PlacedCopyBadge({ book, className }: { book: Book; className?: string }) {
	const access = useCopyAccess(book);
	const names = useCopyPlaceNames(book, access !== null && access !== "no-longer-shared");
	if (!access) return null;
	const { title } = copyAccessText(access, names);
	return (
		<span
			className={cn("flex min-w-0 max-w-full flex-col items-start", className)}
			data-testid="copy-access-badge"
		>
			<span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full bg-warning/10 px-1.5 py-0.5 font-medium text-2xs text-warning">
				<KeyRound className="size-3 shrink-0" />
				<span className="truncate">{title}</span>
			</span>
			{access !== "no-longer-shared" && (
				<span className="max-w-full truncate text-2xs text-muted-foreground">
					Shared by {names.owner}
				</span>
			)}
		</span>
	);
}

/**
 * A copy's access state on the book page: from its place, then whether its
 * file is there once the place is reachable. Undefined only while the
 * connections load; during the file check it is null, since a readable copy
 * shows nothing and holding a card's height would make the page jump.
 */
export function useCopyAccessChecked(book: Book): CopyAccess | null | undefined {
	const connections = connectorHooks.useConnections().data;
	const isStreamed = isStreamedCopy(book);
	const reach = isStreamed ? storageReachOf(book, connections) : "none";
	const place = reach === "here" ? storagePlaceOf(book, connections) : null;
	const { missing } = useCopyFileMissing(book, place);
	if (reach === "checking") return undefined;
	if (reach === "here") return missing ? "file-missing" : null;
	return copyAccessOf(reach);
}

/** Heading, owner line and, when access is what is missing, Get access. */
export function CopyAccessNotice({
	book,
	access,
	className,
	isAccessFirst = false,
}: {
	book: Pick<Book, "copyOwnerId" | "copyConnectorLabel">;
	access: CopyAccess;
	className?: string;
	/** Get access is the page's main action, not one beside a download or an added file. */
	isAccessFirst?: boolean;
}) {
	const names = useCopyPlaceNames(book, access !== "no-longer-shared");
	const { title, sub } = copyAccessText(access, names);
	const [isGetting, setGetting] = useState(false);
	return (
		<div className={cn("flex flex-col items-start gap-1", className)} data-testid="copy-access">
			<p className="m-0 font-medium text-foreground">{title}</p>
			<p className="m-0 text-muted-foreground text-sm">{sub}</p>
			{access === "needs-access" && (
				<>
					<Button
						variant={isAccessFirst ? "default" : "secondary"}
						size={isAccessFirst ? "default" : "sm"}
						className={cn("mt-2", isAccessFirst && PLACEHOLDER_ACTION_WIDTH)}
						onClick={() => setGetting(true)}
					>
						Get access
					</Button>
					<GetAccessSheet
						isOpen={isGetting}
						onClose={() => setGetting(false)}
						owner={names.owner}
						label={names.label}
					/>
				</>
			)}
		</div>
	);
}

/**
 * How to get a connection someone else shares: they show a code, she scans or
 * enters it. Once it is saved, a place in it binds to it.
 */
export function GetAccessSheet({
	isOpen,
	onClose,
	owner,
	label,
	onceSaved = `the book reads from ${label}`,
}: {
	isOpen: boolean;
	onClose: () => void;
	owner: string;
	label: string;
	/** What saving the connection opens, after "Once you save the connection, ". */
	onceSaved?: string;
}) {
	const connections = connectorHooks.useConnections().data;
	const [isPairing, setPairing] = useState(false);
	return (
		<>
			<Modal
				open={isOpen && !isPairing}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
				title={`Get access to ${label}`}
			>
				<p className="m-0 text-muted-foreground text-sm" data-testid="get-access-ask">
					Ask {owner} to open Settings → Your storage → Share with someone and show you the code.
				</p>
				<p className="m-0 text-muted-foreground text-sm">
					Once you save the connection, {onceSaved}.
				</p>
				<Button className="mt-2" onClick={() => setPairing(true)}>
					Scan or enter code
				</Button>
			</Modal>
			<PairDialog
				start={isOpen && isPairing ? { mode: "enter" } : null}
				connections={connections ?? []}
				onClose={() => {
					setPairing(false);
					onClose();
				}}
			/>
		</>
	);
}
