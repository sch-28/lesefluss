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
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { toast } from "@/components/toast";
import type { CollectionSlot } from "@/pages/library/ordered-collection";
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

/** Shares an ordered collection as a list with one friend, or sends them its newer state. */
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
	const entries = useMemo(() => sharedEntriesOf(slots), [slots]);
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
		setError(null);
		setIsConfirmingStop(false);
	}, [isOpen, collectionId]);

	const friends = relationships.data?.friends ?? [];
	const sentTo = new Map(
		(shares.data?.sent ?? [])
			.filter((s) => s.collectionId === collectionId)
			.map((s) => [s.recipient.userId, s]),
	);
	const existing = recipient ? sentTo.get(recipient.userId) : undefined;
	const isBusy = share.isPending || revoke.isPending;
	const canSubmit = recipient !== null && !isBusy && (!needsConsent || confirmRights);
	const who = recipient?.name ?? "Your friend";
	const canAskTogether = !existing?.together;

	const submit = () => {
		if (!recipient || !entries) return;
		setError(null);
		share.mutate(
			{
				recipientId: recipient.userId,
				collectionId,
				name: collectionName,
				entries,
				confirmRights: needsConsent ? confirmRights : undefined,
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
					if (shareErrorReason(err) === "consent_required" && !needsConsent) {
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
					) : relationships.isPending ? (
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
								{who} gets the list: {formatCount(entries.length)}{" "}
								{entries.length === 1 ? "title" : "titles"}, numbers and the order, plus a match key
								per entry so their own files link up. No files, no pictures, no storage links. Later
								edits reach them only when you share again.
							</p>
							<fieldset className="flex flex-col">
								<legend className="sr-only">Share with</legend>
								{friends.map((friend) => {
									const sent = sentTo.get(friend.userId);
									return (
										<label
											key={friend.userId}
											className="flex min-h-12 items-center gap-3 rounded-md px-1 py-2 text-sm has-[:checked]:bg-muted"
										>
											<input
												type="radio"
												name="share-collection-recipient"
												checked={recipient?.userId === friend.userId}
												onChange={() => setRecipient(friend)}
												disabled={isBusy}
											/>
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
							</fieldset>
							{canAskTogether && (
								<label
									className="flex items-start gap-3 rounded-md border border-border p-3 text-sm"
									data-testid="share-collection-together"
								>
									<input
										type="checkbox"
										checked={readTogether}
										onChange={(e) => setReadTogether(e.target.checked)}
										disabled={isBusy}
										className="mt-0.5"
									/>
									<span>
										<span className="font-medium">Read it together</span>
										<span className="mt-1 block text-muted-foreground text-xs">
											{who} is asked to read the list with you. Each of you sees where the other is,
											and nobody waits for anybody.
										</span>
									</span>
								</label>
							)}
							{needsConsent && (
								<label className="flex items-start gap-3 rounded-md border border-border p-3 text-sm">
									<input
										type="checkbox"
										checked={confirmRights}
										onChange={(e) => setConfirmRights(e.target.checked)}
										className="mt-0.5"
									/>
									<span>
										<span className="font-medium">I may share this list</span>
										<span className="mt-1 block text-muted-foreground text-xs">
											Friends can report what you share with them. Asked once.
										</span>
									</span>
								</label>
							)}
							{existing && (
								<Button
									variant="outline"
									size="sm"
									className="self-start"
									disabled={isBusy}
									onClick={() => setIsConfirmingStop(true)}
								>
									{revoke.isPending ? "Stopping…" : `Stop sharing with ${existing.recipient.name}`}
								</Button>
							)}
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
