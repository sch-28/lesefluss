import {
	type BuddyReadSummary,
	hasWords,
	isOnPace,
	isSyncEligible,
	progressPercent,
} from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { cn } from "@lesefluss/ui/utils";
import { Link, useRouter } from "@tanstack/react-router";
import { Users } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { CARD, CARD_BODY } from "@/components/card";
import { SECTION_TITLE } from "@/components/section-header";
import { FriendPickerSheet } from "@/components/social/friend-picker-sheet";
import type { ShareBlocker } from "@/components/social/share-sheet";
import { toast } from "@/components/toast";
import type { Book } from "@/services/db/schema";
import {
	buddyReadErrorReason,
	buddyReadFailureMessage,
	formatDeadline,
	paceText,
	useBuddyRead,
	useBuddyReads,
	useCreateBuddyRead,
} from "@/services/social/buddy-reads";
import { formatPercent } from "@/utils/format-percent";
import { SignedOutSocial } from "../social/signed-out";

/**
 * The buddy read this book belongs to: the running one, else the latest
 * finished one. A page book joined with its own file has another origin than
 * the read, so it matches as the member's linked book too.
 */
export function useBookBuddyRead(
	book: Pick<Book, "id" | "originKey">,
	enabled: boolean,
): BuddyReadSummary | null {
	const reads = useBuddyReads(enabled && book.originKey !== null);
	const matching = (reads.data ?? []).filter(
		(r) => r.originKey === book.originKey || r.myBookId === book.id,
	);
	return matching.find((r) => r.status === "in_progress") ?? matching[0] ?? null;
}

/** Everyone's progress on this book at a glance, linking to the full buddy read. */
export function BookBuddyRead({
	read,
	book,
}: {
	read: BuddyReadSummary;
	book: Pick<Book, "wordCount" | "wordPosition" | "positionUnit">;
}) {
	const detail = useBuddyRead(read.id);
	const myPercent = book.wordCount > 0 ? progressPercent(book) : null;
	const onPace =
		read.status === "in_progress"
			? isOnPace({
					percent: myPercent,
					createdAt: read.createdAt,
					targetDate: read.targetDate,
					now: Date.now(),
				})
			: null;
	const others = (detail.data?.participants ?? []).filter((p) => !p.isSelf);
	return (
		<section className={cn(CARD, CARD_BODY)}>
			<div className="flex items-center justify-between gap-3">
				<h2 className={SECTION_TITLE}>
					{read.status === "finished" ? "Buddy read · finished" : "Buddy read"}
				</h2>
				<Button asChild size="sm" variant="ghost">
					<Link to="/tabs/social/buddy-read/$id" params={{ id: read.id }}>
						Open
					</Link>
				</Button>
			</div>
			{onPace !== null && read.targetDate !== null && (
				<p className="m-0 mb-2 text-muted-foreground text-xs">
					Finish by {formatDeadline(read.targetDate)} · {paceText(onPace)}
				</p>
			)}
			{detail.data?.originUnavailable ? (
				<p className="m-0 text-muted-foreground text-sm">This book is no longer available.</p>
			) : others.length === 0 ? (
				<p className="m-0 text-muted-foreground text-sm">
					{read.pendingInvites > 0 ? "Waiting for your friends to join." : "Nobody else yet."}
				</p>
			) : (
				<ul className="m-0 flex list-none flex-col gap-2 p-0">
					{others.map((p) => (
						<li key={p.identity.userId} className="flex items-center gap-3 text-sm">
							<SocialAvatar name={p.identity.name} avatarUrl={p.identity.avatarUrl} size="sm" />
							<span className="min-w-0 flex-1 truncate">{p.identity.name}</span>
							<span className="text-muted-foreground text-xs">
								{p.finishedAt !== null
									? "Finished"
									: p.percent !== null
										? formatPercent(p.percent)
										: "–"}
							</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

export const BUDDY_READ_BLOCKER_TEXT: Record<ShareBlocker, string> = {
	local_only: "This book is stored on this device only, so friends can't get a copy of it.",
	quota_full:
		"Not enough space in Lesefluss cloud, so this book isn't backed up and friends can't get a copy. Delete books that are backed up to make room (Settings > Lesefluss cloud).",
	not_synced: "This book hasn't reached the cloud yet. Sync first, then start a buddy read.",
	series: "Web-serial chapters can't be read together.",
	checking: "Checking whether this book is in the cloud…",
};

/**
 * Why this book cannot be shared or read together yet; null when it can.
 * `serverContentIds` is undefined while loading. `notBackedUpIds` are books the
 * server refused for lack of storage: unlike `not_synced`, the next sync will not fix them.
 */
export function shareBlockerFor(
	book: Pick<Book, "id" | "seriesId"> & Parameters<typeof isSyncEligible>[0],
	serverContentIds: Set<string> | undefined,
	notBackedUpIds: ReadonlySet<string> = new Set(),
): ShareBlocker | null {
	if (book.seriesId) return "series";
	if (!isSyncEligible(book)) return "local_only";
	if (notBackedUpIds.has(book.id)) return "quota_full";
	if (serverContentIds === undefined) return "checking";
	return serverContentIds.has(book.id) ? null : "not_synced";
}

/**
 * Why a buddy read cannot start on this book yet. A page book's entry syncs
 * without text, so nothing here blocks it: its synced file only decides whether
 * friends without the file get a copy (`pageBuddyReadNote`). A book in the
 * user's storage has its own blocker (`useStorageReadBlocker`).
 */
export function buddyReadBlockerFor(
	book: Pick<Book, "id" | "seriesId" | "positionUnit"> & Parameters<typeof isSyncEligible>[0],
	serverContentIds: Set<string> | undefined,
	notBackedUpIds?: ReadonlySet<string>,
): ShareBlocker | null {
	if (!hasWords(book)) return null;
	return shareBlockerFor(book, serverContentIds, notBackedUpIds);
}

export const PAGE_FILE_NOT_SYNCED_NOTE =
	"This book's file isn't synced, so only friends who have the same file can join. Move it to Lesefluss cloud in Book details so friends without it get a copy.";

/**
 * The start sheet's note for a page book whose own file is not synced. A copy's
 * file is its origin owner's, which this device cannot see, so it gets none;
 * `syncedShas` is undefined while loading.
 */
export function pageBuddyReadNote(
	book: Pick<Book, "positionUnit" | "sourceSha256" | "isCopy">,
	syncedShas: ReadonlySet<string> | undefined,
): string | null {
	if (hasWords(book) || book.isCopy || syncedShas === undefined) return null;
	return book.sourceSha256 && syncedShas.has(book.sourceSha256) ? null : PAGE_FILE_NOT_SYNCED_NOTE;
}

/** Starts a buddy read on this book. Signed out, it explains sign-in instead. */
export function StartBuddyReadSheet({
	isOpen,
	onClose,
	isLoggedIn,
	bookId,
	bookTitle,
	blocker,
	note = null,
	inviteeIds,
}: {
	isOpen: boolean;
	onClose: () => void;
	isLoggedIn: boolean;
	bookId: string;
	bookTitle: string;
	blocker: React.ReactNode;
	note?: React.ReactNode;
	/** Friends ticked from the start. */
	inviteeIds?: readonly string[];
}) {
	const router = useRouter();
	const create = useCreateBuddyRead();
	const [error, setError] = useState<string | null>(null);

	if (!isLoggedIn) {
		return (
			<Drawer open={isOpen} onOpenChange={(open) => !open && onClose()}>
				<DrawerContent>
					<DrawerHeader>
						<DrawerTitle>Start a buddy read</DrawerTitle>
					</DrawerHeader>
					<div className="px-4 pb-8">
						<SignedOutSocial returnTo={`/tabs/library/book/${bookId}`} />
					</div>
				</DrawerContent>
			</Drawer>
		);
	}
	return (
		<FriendPickerSheet
			isOpen={isOpen}
			onClose={() => {
				setError(null);
				onClose();
			}}
			title={`Read "${bookTitle}" together`}
			intro={
				<>
					<Users className="mr-1 inline size-3.5" />
					Invite friends to read this book with you. Everyone who joins sees each other's progress
					on it; friends without the book get their own copy. Up to 8 people, you included.
					{note && <span className="mt-2 block">{note}</span>}
				</>
			}
			blocker={blocker}
			initialSelected={inviteeIds}
			maxSelected={7}
			allowEmpty
			submitLabel="Start buddy read"
			pendingLabel="Starting…"
			isPending={create.isPending}
			error={error}
			onSubmit={(inviteeIds) => {
				setError(null);
				create.mutate(
					{ bookId, inviteeIds },
					{
						onSuccess: ({ buddyReadId }) => {
							toast.success(
								inviteeIds.length > 0 ? "Buddy read started. Invites sent." : "Buddy read started.",
							);
							onClose();
							router.navigate({ to: "/tabs/social/buddy-read/$id", params: { id: buddyReadId } });
						},
						onError: (err) =>
							setError(
								buddyReadErrorReason(err) === "already_member"
									? "You already have a buddy read running for this book."
									: buddyReadFailureMessage(err),
							),
					},
				);
			}}
		/>
	);
}
