import {
	COLLECTION_SHARE_ENTRIES_MAX,
	type SentCollectionShare,
	type SocialIdentity,
} from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerFooter,
	DrawerHeader,
	DrawerTitle,
} from "@lesefluss/ui/drawer";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { Switch } from "@lesefluss/ui/switch";
import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
	LONGEST_FINGERPRINT_FAILURE,
	needsStorageFingerprint,
	StorageFingerprintNote,
	useStorageFingerprints,
} from "@/components/connectors/storage-fingerprint-note";
import { toast } from "@/components/toast";
import type { CollectionSlot } from "@/pages/library/ordered-collection";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import { sharedEntriesOf } from "@/services/social/collection-share-copy";
import {
	collectionShareFailureMessage,
	useCollectionShares,
	useRevokeCollectionShare,
	useShareCollection,
} from "@/services/social/collection-shares";
import { useRelationships } from "@/services/social/friends";
import { shareErrorReason } from "@/services/social/shares";
import { formatCount } from "@/utils/format-number";

function stopSharingConsequence(share: SentCollectionShare): string {
	const name = share.recipient.name;
	const copy =
		share.state === "accepted"
			? `${name} keeps their copy of the list as it is now, but gets no more updates from you. If you share it again and ${name} accepts, that copy is updated.`
			: `The offer is withdrawn; ${name} can no longer add the list.`;
	return share.together ? `${copy} Reading it together ends too.` : copy;
}

const withFingerprints = (
	slots: readonly CollectionSlot[],
	shas: ReadonlyMap<string, string>,
): readonly CollectionSlot[] =>
	slots.map((slot) => {
		if (slot.kind !== "book" || slot.row.book.sourceSha256) return slot;
		const sha = shas.get(slot.row.book.id);
		if (!sha) return slot;
		return { ...slot, row: { ...slot.row, book: { ...slot.row.book, sourceSha256: sha } } };
	});

function longestTitledBook(slots: readonly CollectionSlot[], ids: readonly string[]): string {
	let longest = { id: "", length: -1 };
	for (const s of slots) {
		if (s.kind !== "book" || !ids.includes(s.row.book.id)) continue;
		if (s.row.book.title.length > longest.length)
			longest = { id: s.row.book.id, length: s.row.book.title.length };
	}
	return longest.id;
}

/** Shares a collection as a list, in the order it shows, with one friend, or sends them its newer state. */
export function ShareCollectionSheet({
	isOpen,
	onClose,
	collectionId,
	collectionName,
	slots,
	asksToReadTogether = false,
}: {
	isOpen: boolean;
	onClose: () => void;
	collectionId: string;
	collectionName: string;
	slots: readonly CollectionSlot[];
	/** Opened from "Read together": the ask starts ticked. */
	asksToReadTogether?: boolean;
}) {
	const connections = connectorHooks.useConnections();
	const ownConnectionIds = useMemo(
		() => new Set((connections.data ?? []).filter((c) => !c.sharedBy).map((c) => c.id)),
		[connections.data],
	);
	const [includeStorage, setIncludeStorage] = useState(false);
	const unfingerprinted = useMemo(
		() =>
			slots.flatMap((s) =>
				s.kind === "book" && needsStorageFingerprint(s.row.book) ? [s.row.book.id] : [],
			),
		[slots],
	);
	// A friend's copy matches a place only by its file's fingerprint, so books
	// streamed from storage get theirs before the list goes out.
	const fingerprints = useStorageFingerprints(unfingerprinted, isOpen);
	// Books that got their fingerprint drop out of the list, but their read's height stays held.
	const [readShapeCount, setReadShapeCount] = useState(0);
	if (unfingerprinted.length > readShapeCount) setReadShapeCount(unfingerprinted.length);
	const [readShapeBookId, setReadShapeBookId] = useState("");
	const longestUnread = longestTitledBook(
		slots,
		readShapeBookId ? [...unfingerprinted, readShapeBookId] : unfingerprinted,
	);
	if (longestUnread !== readShapeBookId) setReadShapeBookId(longestUnread);
	const failedLeadOf = (bookId: string) => {
		const slot = slots.find((s) => s.kind === "book" && s.row.book.id === bookId);
		return slot?.kind === "book" ? `Couldn't read "${slot.row.book.title}".` : undefined;
	};
	const isFingerprinted = fingerprints.state.kind === "ready";
	const sharedSlots = useMemo(
		() => withFingerprints(slots, fingerprints.shas),
		[slots, fingerprints.shas],
	);
	const withStorage = useMemo(
		() => sharedEntriesOf(sharedSlots, ownConnectionIds),
		[sharedSlots, ownConnectionIds],
	);
	const canIncludeStorage = withStorage?.some((e) => e.storage) ?? false;
	const plainEntries = useMemo(() => sharedEntriesOf(sharedSlots), [sharedSlots]);
	const entries = includeStorage && canIncludeStorage ? withStorage : plainEntries;
	const relationships = useRelationships(isOpen && entries !== null);
	const shares = useCollectionShares(isOpen && entries !== null);
	const share = useShareCollection();
	const revoke = useRevokeCollectionShare();
	const [recipient, setRecipient] = useState<SocialIdentity | null>(null);
	const [needsConsent, setNeedsConsent] = useState(false);
	const [confirmRights, setConfirmRights] = useState(false);
	const [readTogether, setReadTogether] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [isConfirmingStop, setIsConfirmingStop] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: a fresh open starts clean
	useEffect(() => {
		if (!isOpen) return;
		setRecipient(null);
		setNeedsConsent(false);
		setConfirmRights(false);
		setReadTogether(asksToReadTogether);
		setIncludeStorage(false);
		setError(null);
		setIsConfirmingStop(false);
		setReadShapeCount(0);
	}, [isOpen, collectionId]);

	const friends = relationships.data?.friends ?? [];
	const sentTo = new Map(
		(shares.data?.sent ?? [])
			.filter((s) => s.collectionId === collectionId)
			.map((s) => [s.recipient.userId, s]),
	);
	const existing = recipient ? sentTo.get(recipient.userId) : undefined;
	const isBusy = share.isPending || revoke.isPending;
	// An older server does not say; its 428 on the first share asks instead.
	const asksConsent = needsConsent || shares.data?.rightsConfirmed === false;
	const canSubmit =
		recipient !== null && !isBusy && isFingerprinted && (!asksConsent || confirmRights);
	const canAskTogether = !existing?.together;
	const missing =
		isBusy || canSubmit || !isFingerprinted
			? null
			: recipient === null
				? "Pick a friend to share with."
				: "Confirm that you may share this list.";

	const submit = () => {
		if (!recipient || !entries) return;
		setError(null);
		share.mutate(
			{
				recipientId: recipient.userId,
				collectionId,
				name: collectionName,
				entries,
				confirmRights: asksConsent ? confirmRights : undefined,
				readTogether: canAskTogether && readTogether ? true : undefined,
			},
			{
				onSuccess: () => {
					toast.success(
						existing
							? `Update sent to ${recipient.name}.`
							: `Shared with ${recipient.name}. They'll find it in their inbox.`,
					);
					onClose();
				},
				onError: (err) => {
					// The first share ever asks for the rights confirmation; show the box and keep the pick.
					if (shareErrorReason(err) === "consent_required" && !asksConsent) {
						setNeedsConsent(true);
						return;
					}
					setError(collectionShareFailureMessage(err));
				},
			},
		);
	};

	const stopSharing = () => {
		if (!recipient || !existing) return;
		setError(null);
		revoke.mutate(existing.shareId, {
			onSuccess: () => {
				toast.success(`Stopped sharing with ${recipient.name}.`);
				onClose();
			},
			onError: (err) => setError(collectionShareFailureMessage(err)),
		});
	};

	return (
		<Drawer
			open={isOpen}
			dismissible={!isBusy}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DrawerContent data-testid="share-collection-sheet">
				<DrawerHeader>
					<DrawerTitle className="truncate">Share "{collectionName}"</DrawerTitle>
				</DrawerHeader>
				<div className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto px-4 pb-2">
					{entries === null ? (
						<p className="m-0 text-muted-foreground text-sm">
							{slots.some((s) => s.kind !== "gap")
								? `A shared list holds at most ${formatCount(COLLECTION_SHARE_ENTRIES_MAX)} entries.`
								: "Add books or entries first; an empty collection can't be shared."}
						</p>
					) : relationships.isPending || shares.isPending ? (
						<p className="m-0 text-muted-foreground text-sm">Loading your friends…</p>
					) : relationships.isError ? (
						<div className="flex flex-col gap-2">
							<p className="m-0 text-muted-foreground text-sm">Couldn't load your friends.</p>
							<Button variant="outline" size="sm" onClick={() => void relationships.refetch()}>
								Retry
							</Button>
						</div>
					) : friends.length === 0 ? (
						<div className="flex flex-col items-center gap-2 py-4 text-center">
							<Users className="size-8 text-muted-foreground" />
							<p className="m-0 text-muted-foreground text-sm">
								Lists are shared with friends. Add one first.
							</p>
							<Button asChild variant="outline" size="sm" onClick={onClose}>
								<Link to="/tabs/social">Open Social</Link>
							</Button>
						</div>
					) : (
						<>
							<p className="m-0 text-muted-foreground text-sm" data-testid="share-collection-what">
								Your friend gets the list: {formatCount(entries.length)}{" "}
								{entries.length === 1 ? "title" : "titles"}, numbers and the order, plus a match key
								per entry so their own files link up. No files, no pictures, and no storage links
								unless you include them below. Later edits reach them only when you share again.
							</p>
							<RadioGroup
								aria-label="Share with"
								value={recipient?.userId ?? ""}
								onValueChange={(userId) =>
									setRecipient(friends.find((f) => f.userId === userId) ?? null)
								}
								disabled={isBusy}
								className="gap-0"
							>
								{friends.map((friend) => {
									const sent = sentTo.get(friend.userId);
									const id = `share-collection-recipient-${friend.userId}`;
									return (
										<label
											key={friend.userId}
											htmlFor={id}
											className="flex min-h-12 cursor-pointer items-center gap-3 rounded-md px-1 py-2 text-sm has-[[data-state=checked]]:bg-muted"
										>
											<RadioGroupItem id={id} value={friend.userId} />
											<SocialAvatar name={friend.name} avatarUrl={friend.avatarUrl} size="md" />
											<span className="min-w-0 flex-1">
												<span className="block truncate font-medium text-foreground">
													{friend.name}
												</span>
												<span className="block truncate text-muted-foreground text-xs">
													{sent
														? sent.state === "accepted"
															? "Has this list"
															: "Shared, not answered yet"
														: `@${friend.handle}`}
												</span>
											</span>
										</label>
									);
								})}
							</RadioGroup>
							<label
								className="flex items-start gap-3 rounded-md border border-border p-3 text-sm has-[:disabled]:opacity-60"
								data-testid="share-collection-together"
							>
								<input
									type="checkbox"
									checked={canAskTogether ? readTogether : true}
									onChange={(e) => setReadTogether(e.target.checked)}
									disabled={isBusy || !canAskTogether}
									className="mt-0.5 size-4 shrink-0 accent-primary"
								/>
								<span>
									<span className="font-medium">
										{canAskTogether ? "Read it together" : "Already asked to read it together"}
									</span>
									<span className="mt-1 block text-muted-foreground text-xs">
										Your friend is asked to read the list with you. Each of you sees where the other
										is, and nobody waits for anybody.
									</span>
								</span>
							</label>
							{canIncludeStorage && (
								<label
									htmlFor="share-collection-storage-switch"
									className="flex cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm has-[:disabled]:opacity-60"
									data-testid="share-collection-storage"
								>
									<span className="min-w-0 flex-1">
										<span className="font-medium">Include where books are in your storage</span>
										<span className="mt-1 block text-muted-foreground text-xs">
											Your friend sees each book's file path and which of your storages it is in,
											never your keys. A friend you shared that storage with can add the books from
											it.
										</span>
									</span>
									<Switch
										id="share-collection-storage-switch"
										checked={includeStorage}
										onCheckedChange={setIncludeStorage}
										disabled={isBusy}
										aria-label="Include where books are in your storage"
									/>
								</label>
							)}
							{asksConsent && (
								<label
									className="flex items-start gap-3 rounded-md border border-border p-3 text-sm"
									data-testid="share-collection-consent"
								>
									<input
										type="checkbox"
										checked={confirmRights}
										onChange={(e) => setConfirmRights(e.target.checked)}
										disabled={isBusy}
										className="mt-0.5 size-4 shrink-0 accent-primary"
									/>
									<span>
										<span className="font-medium">I may share this list</span>
										<span className="mt-1 block text-muted-foreground text-xs">
											Friends can report what you share with them. Asked once.
										</span>
									</span>
								</label>
							)}
							{/* Kept in place while hidden, so picking a friend moves no row. */}
							<Button
								variant="outline"
								size="sm"
								className={existing ? "self-start" : "invisible self-start"}
								aria-hidden={!existing}
								tabIndex={existing ? undefined : -1}
								disabled={isBusy || !existing}
								onClick={() => setIsConfirmingStop(true)}
							>
								<span className="truncate">
									{revoke.isPending
										? "Stopping…"
										: existing
											? `Stop sharing with ${existing.recipient.name}`
											: "Stop sharing"}
								</span>
							</Button>
							{/* The hint line takes the read's note's place over its hidden shape, so the sheet keeps its height when the read ends. */}
							<div className="grid *:col-start-1 *:row-start-1">
								{readShapeCount > 0 && (
									<div
										aria-hidden="true"
										inert
										className="invisible grid *:col-start-1 *:row-start-1"
										data-testid="share-collection-read-shape"
									>
										<StorageFingerprintNote
											state={{
												kind: "running",
												percent: 0,
												done: readShapeCount - 1,
												count: readShapeCount,
											}}
											onRetry={() => {}}
										/>
										{/* A failed read adds its Retry; the longest title's failure holds that height too. */}
										<StorageFingerprintNote
											state={{
												kind: "failed",
												code: LONGEST_FINGERPRINT_FAILURE,
												bookId: readShapeBookId,
											}}
											onRetry={() => {}}
											failedLead={failedLeadOf}
										/>
									</div>
								)}
								{isFingerprinted ? (
									<p
										className="m-0 min-h-5 text-muted-foreground text-sm"
										data-testid="share-collection-missing"
										aria-live="polite"
									>
										{missing}
									</p>
								) : (
									<StorageFingerprintNote
										state={fingerprints.state}
										onRetry={fingerprints.retry}
										failedLead={failedLeadOf}
									/>
								)}
							</div>
							{error && (
								<p className="m-0 text-destructive text-sm" role="alert">
									{error}
								</p>
							)}
						</>
					)}
				</div>
				<DrawerFooter className="flex-row gap-2 md:justify-end">
					<Button variant="outline" className="md:flex-none" disabled={isBusy} onClick={onClose}>
						{entries === null || friends.length === 0 ? "Close" : "Cancel"}
					</Button>
					{entries !== null && friends.length > 0 && (
						<Button className="min-w-0 flex-1 md:flex-none" disabled={!canSubmit} onClick={submit}>
							<span className="truncate">
								{share.isPending
									? "Sharing…"
									: !recipient
										? "Share"
										: existing
											? `Send update to ${recipient.name}`
											: `Share with ${recipient.name}`}
							</span>
						</Button>
					)}
				</DrawerFooter>
			</DrawerContent>
			{existing && (
				<ConfirmDialog
					open={isConfirmingStop}
					onOpenChange={setIsConfirmingStop}
					title={`Stop sharing with ${existing.recipient.name}?`}
					description={stopSharingConsequence(existing)}
					confirmLabel="Stop sharing"
					destructive
					onConfirm={stopSharing}
				/>
			)}
		</Drawer>
	);
}
