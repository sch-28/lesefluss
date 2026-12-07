import type {
	CollectionRead,
	CollectionReadMember,
	CollectionReadPlace,
	CollectionReadState,
	SocialIdentity,
} from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Users } from "lucide-react";
import { useState } from "react";
import { useSyncContext } from "@/contexts/sync-context";
import { queries } from "@/services/db/queries";
import {
	type CollectionReadPlaceJoined,
	collectionReadFailureMessage,
	useCollectionRead,
	useJoinCollectionReadPlace,
	useSetCollectionRead,
	useStartCollectionReadPlace,
} from "../../services/social/collection-reads";
import { CARD_TILE, Card } from "../card";
import { formatSeriesNumber } from "../collections/series-numbering";
import { ConfirmDialog } from "../confirm-dialog";
import { toast } from "../toast";
import { BuddyTrack, type TrackRider } from "./buddy-track";

/** One shared list the viewer reads, or was asked to read, together with a friend. */
export type CollectionReadItem = {
	shareId: string;
	friend: SocialIdentity | null;
	state: CollectionReadState;
};

const placeNumber = (place: CollectionReadPlace) =>
	formatSeriesNumber(place.number ?? place.index + 1);
const placeName = (place: CollectionReadPlace) => `${placeNumber(place)} ${place.title}`;

function listOf(names: string[]): string {
	if (names.length <= 1) return names.join("");
	return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export function skippedNote(track: Pick<CollectionRead, "skipped" | "skippedCount">): string {
	const rest = track.skippedCount - track.skipped.length;
	const names = [...track.skipped.map(placeName), ...(rest > 0 ? [`${rest} more`] : [])];
	if (names.length === 0) return "Nobody waits: either of you can read ahead.";
	const plural = track.skippedCount > 1;
	return `${listOf(names)} ${plural ? "are" : "is"} missing for both of you and ${plural ? "are" : "is"} skipped. Nobody waits: either of you can read ahead.`;
}

/** The share of the list read before the reader's place: empty before the first, full once through. */
export function trackPercent(
	member: Pick<CollectionReadMember, "current" | "finishedCount">,
	entryCount: number,
): number {
	if (!member.current || entryCount <= 0) return member.finishedCount > 0 ? 100 : 0;
	return (member.current.index / entryCount) * 100;
}

function trackLabel(member: CollectionReadMember): string {
	const who = member.isSelf ? "You" : member.identity.name;
	if (member.current) return `${who} · ${placeNumber(member.current)}`;
	return `${who} · ${member.finishedCount > 0 ? "done" : "no books yet"}`;
}

/** BuddyTrack keeps labels apart only for riders this far apart; closer ones share the reader's label. */
const LABEL_GAP_PERCENT = 18;
/** Riders closer than this would cover each other's avatar. */
const AVATAR_GAP_PERCENT = 6;
/** A full avatar with the reader's outline, so a rider on the reader's spot is seen whole. */
const NUDGE_PX = 36;

/** Which way a rider this close to the reader moves away from them: 0 when far enough apart. */
function awayFromSelf(friend: number, self: number): number {
	const diff = friend - self;
	if (Math.abs(diff) >= AVATAR_GAP_PERCENT) return 0;
	return diff !== 0 ? Math.sign(diff) : self < 50 ? 1 : -1;
}

/** Nudged outwards this near an end, an avatar could pass the track's padding even on a narrow card. */
const EDGE_PERCENT = 20;

/** Past the track's padding at either end the avatar would be clipped, so the reader moves instead. */
const pushesOffTrack = (percent: number, away: number) =>
	(away < 0 && percent < EDGE_PERCENT) || (away > 0 && percent > 100 - EDGE_PERCENT);

export function ridersOf(
	members: readonly CollectionReadMember[],
	entryCount: number,
): TrackRider[] {
	const riders = members.map((m) => ({
		key: m.identity.userId,
		name: m.isSelf ? "You" : m.identity.name,
		avatarUrl: m.identity.avatarUrl,
		isSelf: m.isSelf,
		percent: trackPercent(m, entryCount),
		label: trackLabel(m),
	}));
	const self = riders.find((r) => r.isSelf);
	const close = riders.filter(
		(r) => !r.isSelf && self && Math.abs(r.percent - self.percent) < LABEL_GAP_PERCENT,
	);
	if (!self || close.length === 0) return riders;
	const nudges = new Map(
		close.map((r) => {
			const away = awayFromSelf(r.percent, self.percent);
			return [r, pushesOffTrack(r.percent, away) ? { self: -away } : { friend: away }];
		}),
	);
	const selfNudge = [...nudges.values()].find((n) => n.self)?.self ?? 0;
	return riders.map((r) =>
		r === self
			? {
					...r,
					label: [self, ...close].map((c) => c.label).join(", "),
					...(selfNudge && { nudgePx: selfNudge * NUDGE_PX }),
				}
			: close.includes(r)
				? { ...r, label: undefined, nudgePx: (nudges.get(r)?.friend ?? 0) * NUDGE_PX }
				: r,
	);
}

/**
 * The reading-together cards of a collection's page: an ask to answer, an ask
 * waiting for the friend, or the two readers' track with the place they meet next.
 */
export function CollectionReadCards({
	items,
	onOpenBook,
	onOpenBuddyRead,
}: {
	items: readonly CollectionReadItem[];
	onOpenBook: (bookId: string) => void;
	onOpenBuddyRead: (buddyReadId: string) => void;
}) {
	if (items.length === 0) return null;
	return (
		<div className="mt-6 flex flex-col gap-3" data-testid="collection-read">
			{items.map((item) =>
				item.state === "active" ? (
					<ActiveCard
						key={item.shareId}
						item={item}
						onOpenBook={onOpenBook}
						onOpenBuddyRead={onOpenBuddyRead}
					/>
				) : (
					<AskCard key={item.shareId} item={item} />
				),
			)}
		</div>
	);
}

function AskCard({ item }: { item: CollectionReadItem }) {
	const set = useSetCollectionRead();
	const name = item.friend?.name ?? "Your friend";
	const answer = (action: "join" | "leave", done: string) =>
		set.mutate(
			{ shareId: item.shareId, action },
			{
				onSuccess: () => toast.success(done),
				onError: (err) => toast.error(collectionReadFailureMessage(err)),
			},
		);
	const isAsked = item.state === "invited_by_them";
	return (
		<Card data-testid="collection-read-ask">
			<p className="m-0 flex items-start gap-2 text-sm">
				<Users className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
				<span>
					{isAsked
						? `${name} asks to read this list together with you. You see where each of you is, and nobody waits for anybody.`
						: `You asked ${name} to read this list together. It starts once they say yes.`}
				</span>
			</p>
			<div className="flex flex-wrap gap-2">
				{isAsked && (
					<Button
						size="sm"
						variant="secondary"
						disabled={set.isPending}
						onClick={() => answer("join", `You read this list with ${name} now.`)}
					>
						Read together
					</Button>
				)}
				<Button
					size="sm"
					variant="outline"
					disabled={set.isPending}
					onClick={() => answer("leave", isAsked ? "Answered: not now." : "Ask taken back.")}
				>
					{isAsked ? "Not now" : "Take back"}
				</Button>
			</div>
		</Card>
	);
}

function ActiveCard({
	item,
	onOpenBook,
	onOpenBuddyRead,
}: {
	item: CollectionReadItem;
	onOpenBook: (bookId: string) => void;
	onOpenBuddyRead: (buddyReadId: string) => void;
}) {
	const read = useCollectionRead(item.shareId);
	const set = useSetCollectionRead();
	const start = useStartCollectionReadPlace();
	const join = useJoinCollectionReadPlace();
	const { syncNow } = useSyncContext();
	const [isStopping, setStopping] = useState(false);
	const track = read.data;
	const friend = track?.members.find((m) => !m.isSelf)?.identity ?? item.friend;
	const name = friend?.name ?? "your friend";

	if (read.isError) return null;
	if (!track) {
		return <Card className="h-56" aria-busy="true" data-testid="collection-read-card" />;
	}

	const riders = ridersOf(track.members, track.entryCount);
	const next = track.next;
	const isBusy = start.isPending || join.isPending;

	const openJoined = async (joined: CollectionReadPlaceJoined, ownBookId: string | null) => {
		const bookId = joined.bookId ?? ownBookId;
		if (!bookId) return onOpenBuddyRead(joined.buddyReadId);
		if (bookId === ownBookId) return onOpenBook(bookId);
		// Joining without the same book makes a copy on the server; it has to arrive before it opens.
		// syncNow reports its own failure and never rejects, so look for the copy itself.
		await syncNow();
		if (await queries.getBook(bookId)) return onOpenBook(bookId);
		toast.error("Joined, but the book has not arrived yet. It comes with the next sync.");
		onOpenBuddyRead(joined.buddyReadId);
	};
	const startPlace = (onSuccess: (joined: CollectionReadPlaceJoined) => void) => {
		if (!next) return;
		start.mutate(
			{ shareId: track.shareId, index: next.place.index, version: track.version },
			{ onSuccess, onError: (err) => toast.error(collectionReadFailureMessage(err)) },
		);
	};
	const startNext = () =>
		startPlace((joined) => {
			if (!next) return;
			toast.success(`${placeNumber(next.place)} is a buddy read with ${name} now.`);
			void openJoined(joined, next.bookId);
		});
	const joinNext = () => {
		if (!next) return;
		const onSuccess = (joined: CollectionReadPlaceJoined) => void openJoined(joined, next.bookId);
		if (!next.inviteId) return startPlace(onSuccess);
		join.mutate(next.inviteId, {
			onSuccess,
			onError: (err) => toast.error(collectionReadFailureMessage(err)),
		});
	};

	return (
		<Card
			title={`Reading together with ${friend?.name ?? "a friend"}`}
			aside={
				<Button size="sm" variant="ghost" onClick={() => setStopping(true)}>
					Stop
				</Button>
			}
			data-testid="collection-read-card"
		>
			<BuddyTrack riders={riders} />
			<div className={CARD_TILE} data-testid="collection-read-next">
				{next ? (
					<NextPlace
						track={track}
						name={name}
						isBusy={isBusy}
						onStart={startNext}
						onJoin={joinNext}
						onOpen={() => next.bookId && onOpenBook(next.bookId)}
					/>
				) : (
					<p className="m-0 text-sm">You are both through the list.</p>
				)}
			</div>
			<p className="m-0 text-muted-foreground text-xs" data-testid="collection-read-skipped">
				{skippedNote(track)}
			</p>
			<ConfirmDialog
				open={isStopping}
				onOpenChange={setStopping}
				title="Stop reading together?"
				description={`The list stays yours. You leave the buddy reads of this list that ${name} started; the ones you started keep running.`}
				confirmLabel="Stop"
				destructive
				onConfirm={() =>
					set.mutate(
						{ shareId: item.shareId, action: "leave" },
						{ onError: (err) => toast.error(collectionReadFailureMessage(err)) },
					)
				}
			/>
		</Card>
	);
}

function NextPlace({
	track,
	name,
	isBusy,
	onStart,
	onJoin,
	onOpen,
}: {
	track: CollectionRead;
	name: string;
	isBusy: boolean;
	onStart: () => void;
	onJoin: () => void;
	onOpen: () => void;
}) {
	const next = track.next;
	if (!next) return null;
	const at = placeNumber(next.place);
	const both = track.lastShared
		? `You and ${name} both finished ${placeName(track.lastShared)}. `
		: "";
	const isMineOpen = next.mine === "reading" || next.mine === "finished";
	const lead = `${both}${placeName(next.place)} is next.`;
	const text: Record<typeof next.state, string> = {
		start: `${lead} ${isMineOpen ? `You are already in it; ${name} can join any time.` : "Start it together whenever you like."}`,
		join: `${lead} ${name} started it together with you.`,
		invited: `${lead} ${name} is invited and can join any time.`,
		together: `${lead} You read it together.`,
		theirs: `${lead} Only ${name} has a book for it; add yours to read along.`,
	};
	const action =
		next.state === "start" && next.bookId
			? { label: `Start ${at} together`, onClick: onStart }
			: next.state === "join"
				? { label: `Join ${at}`, onClick: onJoin }
				: next.bookId
					? { label: `Open ${at}`, onClick: onOpen }
					: null;
	return (
		<div className="flex flex-col gap-3">
			<p className="m-0 text-sm">{text[next.state]}</p>
			{action && (
				<Button
					size="sm"
					variant="outline"
					className="self-start"
					disabled={isBusy}
					onClick={action.onClick}
				>
					{action.label}
				</Button>
			)}
		</div>
	);
}
