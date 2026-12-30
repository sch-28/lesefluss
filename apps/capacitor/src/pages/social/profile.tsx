import type { BuddyReadSummary, ProfileStats, ProfileView, SocialIdentity } from "@lesefluss/core";
import { ratingStars } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { SocialAvatar } from "@lesefluss/ui/social-avatar";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@lesefluss/ui/tabs";
import { cn } from "@lesefluss/ui/utils";
import { Link } from "@tanstack/react-router";
import {
	Ban,
	BookOpen,
	ChevronRight,
	Eye,
	Flag,
	Lock,
	MoreHorizontal,
	Pencil,
	Plus,
	UserMinus,
	UserPlus,
	UserRound,
	Users,
} from "lucide-react";
import { useState } from "react";
import { ActionSheet, type ActionSheetItem } from "@/components/action-sheet";
import { PageHeader } from "@/components/app-shell/page-header";
import { CARD, CARD_SURFACE } from "@/components/card";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { MedalGrid } from "@/components/milestones/milestone-medals";
import { PageBody } from "@/components/page-body";
import { BuddyReadCard } from "@/components/social/buddy-read-card";
import { CoverBackdrop } from "@/components/social/cover-backdrop";
import { ProfileHighlights } from "@/components/social/profile-highlights";
import { ReportSheet, type ReportTarget } from "@/components/social/report-sheet";
import {
	CoverShelf,
	ListCard,
	profileCoverSrc,
	SECTION_ACTION,
	SocialSection,
	useCurrentBook,
} from "@/components/social/social-ui";
import { StartBuddyReadPicker } from "@/components/social/start-buddy-read-picker";
import { SpeedChip, SpeedChipStatic } from "@/components/speed-chip/speed-chip";
import { StatTile } from "@/components/stat-tile";
import { toast } from "@/components/toast";
import { AuthedFetchError } from "@/services/authed-fetch";
import { useBuddyReads } from "@/services/social/buddy-reads";
import { useIsOnline } from "@/services/social/cache";
import {
	socialErrorMessage,
	useBlockUser,
	useRelationships,
	useRemoveFriend,
} from "@/services/social/friends";
import { useProfileView } from "@/services/social/profile-view";
import { knownMilestones } from "@/services/stats/milestones";
import { formatDuration, formatMonth } from "@/utils/date-utils";
import { formatCount } from "@/utils/format-number";
import { formatPercent } from "@/utils/format-percent";
import { PersonRow } from "./person-row";
import { selectedStatTiles } from "./selected-stat-tiles";
import { OfflineNotice, SocialGate, Spinner } from "./social-gate";

export const PROFILE_TABS = ["books", "friends", "buddy-reads", "stats"] as const;
export type ProfileTab = (typeof PROFILE_TABS)[number];
export const isProfileTab = (value: unknown): value is ProfileTab =>
	typeof value === "string" && (PROFILE_TABS as readonly string[]).includes(value);

export type ProfileSearch = { as?: "friend"; tab?: Exclude<ProfileTab, "books"> };

/** The profile route's search: Books is the default, so it never shows in the URL. */
export function parseProfileSearch(search: Record<string, unknown>): ProfileSearch {
	return {
		...(search.as === "friend" ? { as: "friend" as const } : {}),
		...(isProfileTab(search.tab) && search.tab !== "books" ? { tab: search.tab } : {}),
	};
}

type StatTileSpec = { label: string; value: string; isStreak?: boolean };

export function statTiles(stats: ProfileStats): StatTileSpec[] {
	const tiles: StatTileSpec[] = [
		{ label: "Finished this year", value: String(stats.booksFinishedThisYear) },
		{ label: "Words read", value: formatCount(stats.wordsRead) },
	];
	if (stats.currentStreakDays !== null) {
		tiles.push({ label: "Day streak", value: String(stats.currentStreakDays), isStreak: true });
	}
	if (stats.longestStreakDays !== null) {
		const n = stats.longestStreakDays;
		tiles.push({ label: "Longest streak", value: `${n} ${n === 1 ? "day" : "days"}` });
	}
	if (stats.readingTimeMs !== null) {
		tiles.push({ label: "Reading time", value: formatDuration(stats.readingTimeMs) });
	}
	return tiles;
}

/** The viewer's own buddy reads that `friendId` is a member of, running ones first. */
export function buddyReadsWith(
	reads: readonly BuddyReadSummary[],
	friendId: string,
): BuddyReadSummary[] {
	return reads
		.filter((r) => r.members.some((m) => !m.isSelf && m.identity.userId === friendId))
		.sort((a, b) => Number(a.status === "finished") - Number(b.status === "finished"));
}

function friendsSinceLabel(ms: number | null): string | null {
	if (ms === null) return null;
	return `Friends since ${formatMonth(ms, { month: "short", year: "numeric" })}`;
}

/** Holds its place while the count loads, so the tabs after it do not shift. */
function TabCount({ n }: { n: number | undefined }) {
	return (
		<span className={cn("text-muted-foreground tabular-nums", n === undefined && "invisible")}>
			{n ?? 0}
		</span>
	);
}

type Mode = "own" | "preview" | "friend";

function ProfileHeader({
	view,
	mode,
	onStartBuddyRead,
	onMore,
}: {
	view: ProfileView;
	mode: Mode;
	onStartBuddyRead: () => void;
	onMore: () => void;
}) {
	const { identity, friendsSince } = view.header;
	const ownBook = useCurrentBook();
	const shownBook = view.sections.currentlyReading?.[0];
	const nowReading =
		mode === "own"
			? ownBook && { title: ownBook.title, percent: ownBook.percent, cover: ownBook.coverSrc }
			: shownBook && {
					title: shownBook.title,
					percent: shownBook.progressPercent,
					cover: profileCoverSrc(shownBook.cover),
				};
	const caption =
		mode === "preview" ? "Preview: what a friend sees" : friendsSinceLabel(friendsSince);

	return (
		<div
			// ui-rules-allow: card-surface -- a hero, not a card
			className="relative mt-3 overflow-hidden rounded-3xl border border-border bg-card text-card-foreground"
			data-testid="profile-header"
		>
			<CoverBackdrop src={nowReading?.cover ?? null} />
			<div className="relative flex flex-col items-center px-4 pt-6 pb-5 text-center">
				<SocialAvatar
					name={identity.name}
					avatarUrl={identity.avatarUrl}
					className="size-24 text-2xl"
				/>
				<h1 className="mt-3 mb-0 line-clamp-2 max-w-full text-balance break-words font-semibold text-2xl tracking-tight">
					{identity.name}
				</h1>
				<p className="m-0 max-w-full truncate text-muted-foreground text-sm">@{identity.handle}</p>
				{caption && <p className="mt-1 mb-0 text-muted-foreground text-xs">{caption}</p>}
				{nowReading && (
					<p className="mt-3 mb-0 flex max-w-full items-center gap-2 text-sm">
						<BookOpen className="size-4 shrink-0 text-primary" />
						<span className="truncate font-medium">{nowReading.title}</span>
						<span className="shrink-0 text-muted-foreground tabular-nums">
							{formatPercent(nowReading.percent)}
						</span>
					</p>
				)}
				{view.bio && (
					<p className="mt-3 mb-0 max-w-md whitespace-pre-line text-foreground text-sm">
						{view.bio}
					</p>
				)}
				{mode === "own" ? (
					<SpeedChip className="mt-3" />
				) : (
					<FriendSpeedChip sections={view.sections} />
				)}
				{mode === "own" && (
					<div className="mt-4 flex items-center gap-2">
						<Button asChild variant="outline" size="sm">
							<Link to="/tabs/settings/social">
								<Pencil /> Edit profile
							</Link>
						</Button>
						<Button asChild variant="ghost" size="sm">
							<Link
								to="/tabs/social/profile/$userId"
								params={{ userId: identity.userId }}
								search={{ as: "friend" }}
							>
								<Eye /> Preview
							</Link>
						</Button>
					</div>
				)}
				{mode === "friend" && (
					<div className="mt-4 flex items-center gap-2">
						<Button size="sm" onClick={onStartBuddyRead}>
							<BookOpen /> Start a buddy read
						</Button>
						<Button variant="outline" size="icon" aria-label="More" onClick={onMore}>
							<MoreHorizontal />
						</Button>
					</div>
				)}
			</div>
		</div>
	);
}

function PrivateNotice({ name, mode }: { name: string; mode: Mode }) {
	return (
		<div className={cn(CARD_SURFACE, "mt-4 px-4 py-5 text-center")}>
			<Lock className="mx-auto mb-2 size-8 text-muted-foreground" />
			<p className="m-0 text-muted-foreground text-sm">
				{mode === "preview"
					? "Your profile is private, so friends only see your name, handle and picture."
					: `${name} keeps their profile private.`}
			</p>
			{mode === "preview" && (
				<Button asChild variant="outline" size="sm" className="mt-3">
					<Link to="/tabs/settings/social/visibility">Change who sees what</Link>
				</Button>
			)}
		</div>
	);
}

function BooksTab({ view, name }: { view: ProfileView; name: string }) {
	const { currentlyReading, finished, highlights } = view.sections;
	if (!currentlyReading && !finished) {
		return highlights ? null : <EmptyText>{name} doesn't show their books.</EmptyText>;
	}
	return (
		<>
			{currentlyReading && (
				<SocialSection title="Reading now">
					{currentlyReading.length === 0 ? (
						<EmptyText>Nothing in progress right now.</EmptyText>
					) : (
						<CoverShelf
							items={currentlyReading.map((book) => ({
								key: book.key,
								title: book.title,
								author: book.author,
								coverSrc: profileCoverSrc(book.cover),
								percent: book.progressPercent,
								detail: formatPercent(book.progressPercent),
							}))}
						/>
					)}
				</SocialSection>
			)}
			{finished && (
				<SocialSection title="Finished">
					{finished.length === 0 ? (
						<EmptyText>No finished books yet.</EmptyText>
					) : (
						<CoverShelf
							items={finished.map((book) => ({
								key: book.key,
								title: book.title,
								author: book.author,
								coverSrc: profileCoverSrc(book.cover),
								detail:
									book.rating !== null
										? `★ ${ratingStars(book.rating)}`
										: (book.finishedOn ?? undefined),
							}))}
						/>
					)}
				</SocialSection>
			)}
		</>
	);
}

function EmptyText({ children }: { children: React.ReactNode }) {
	return <p className="m-0 py-4 text-center text-muted-foreground text-sm">{children}</p>;
}

function PeopleList({ people, empty }: { people: readonly SocialIdentity[]; empty: string }) {
	if (people.length === 0) return <EmptyText>{empty}</EmptyText>;
	return (
		<ListCard>
			{people.map((person) => (
				<PersonRow key={person.userId} person={person} linkToProfile />
			))}
		</ListCard>
	);
}

function OwnFriendsTab() {
	const relationships = useRelationships();
	if (relationships.isPending) return <Spinner />;
	if (relationships.isError && !relationships.data) {
		return (
			<OfflineNotice onRetry={() => void relationships.refetch()}>
				Couldn't load your friends.
			</OfflineNotice>
		);
	}
	const friends = relationships.data.friends;
	return (
		<SocialSection
			action={
				<Link to="/tabs/social/invite-link" className={SECTION_ACTION}>
					<UserPlus className="size-4" />
					Invite a friend
				</Link>
			}
		>
			{friends.length === 0 ? (
				<EmptyText>No friends yet. Invite someone to read with.</EmptyText>
			) : (
				<ListCard>
					{friends.map((friend) => (
						<PersonRow
							key={friend.userId}
							person={friend}
							linkToProfile
							subtitle={
								friend.nowReading
									? `${friend.nowReading.title}, ${formatPercent(friend.nowReading.progressPercent)}`
									: undefined
							}
						/>
					))}
				</ListCard>
			)}
		</SocialSection>
	);
}

function FriendFriendsTab({ view, name }: { view: ProfileView; name: string }) {
	if (view.friendCount === undefined) {
		return <EmptyText>{name} keeps their friends private.</EmptyText>;
	}
	const mutual = view.mutualFriends;
	const total = `${view.friendCount} ${view.friendCount === 1 ? "friend" : "friends"}`;
	// The viewer is one of the friends but never listed in common.
	const others = mutual ? view.friendCount - mutual.length - 1 : 0;
	return (
		<SocialSection
			title={mutual ? `${mutual.length} in common` : total}
			subtitle={
				others > 0
					? `${name}'s ${others} other ${others === 1 ? "friend is" : "friends are"} not shown.`
					: undefined
			}
		>
			{mutual && <PeopleList people={mutual} empty={`No friends in common with ${name} yet.`} />}
		</SocialSection>
	);
}

function OwnBuddyReadsTab({ onStart }: { onStart: () => void }) {
	const reads = useBuddyReads();
	if (reads.isPending) return <Spinner />;
	if (reads.isError && !reads.data) {
		return (
			<OfflineNotice onRetry={() => void reads.refetch()}>
				Couldn't load your buddy reads.
			</OfflineNotice>
		);
	}
	const active = reads.data.filter((r) => r.status === "in_progress");
	const finished = reads.data.filter((r) => r.status === "finished");
	return (
		<>
			<SocialSection
				title={`${active.length} active`}
				action={
					<button type="button" onClick={onStart} className={SECTION_ACTION}>
						<Plus className="size-4" />
						Start one
					</button>
				}
			>
				{active.length === 0 ? (
					<EmptyText>No buddy read running. Start one with a friend.</EmptyText>
				) : (
					<div className="flex flex-col gap-3">
						{active.map((read, i) => (
							<BuddyReadCard key={read.id} read={read} index={i} />
						))}
					</div>
				)}
			</SocialSection>
			{finished.length > 0 && (
				<SocialSection title="Finished together">
					<div className="flex flex-col gap-3">
						{finished.map((read, i) => (
							<BuddyReadCard key={read.id} read={read} index={i} />
						))}
					</div>
				</SocialSection>
			)}
		</>
	);
}

function FriendBuddyReadsTab({ friend, mode }: { friend: SocialIdentity; mode: Mode }) {
	const reads = useBuddyReads();
	if (mode === "preview") {
		return <EmptyText>Each friend sees the buddy reads they share with you.</EmptyText>;
	}
	if (reads.isPending) return <Spinner />;
	if (reads.isError && !reads.data) {
		return (
			<OfflineNotice onRetry={() => void reads.refetch()}>
				Couldn't load your buddy reads.
			</OfflineNotice>
		);
	}
	const shared = buddyReadsWith(reads.data, friend.userId);
	return (
		<SocialSection title="With you">
			{shared.length === 0 ? (
				<EmptyText>No buddy reads with {friend.name} yet.</EmptyText>
			) : (
				<div className="flex flex-col gap-3">
					{shared.map((read, i) => (
						<BuddyReadCard key={read.id} read={read} index={i} />
					))}
				</div>
			)}
		</SocialSection>
	);
}

/** A friend's speed shows only when they selected it; older servers send it with every stat. */
function FriendSpeedChip({ sections }: { sections: ProfileView["sections"] }) {
	const { selectedStats, stats } = sections;
	if (selectedStats) {
		if (selectedStats.readingSpeedWpm === undefined) return null;
		return (
			<SpeedChipStatic
				className="mt-3"
				speeds={selectedStats.speeds ?? { reading: selectedStats.readingSpeedWpm }}
			/>
		);
	}
	if (!stats) return null;
	// Older servers send only the mixed speed.
	return (
		<SpeedChipStatic className="mt-3" speeds={stats.speeds ?? { reading: stats.readingSpeedWpm }} />
	);
}

function StatCell({ tile, linksToStats }: { tile: StatTileSpec; linksToStats: boolean }) {
	const content = (
		<StatTile value={tile.value} label={tile.label} size="lg" className={cn(CARD, "h-full p-3")} />
	);
	if (!linksToStats) return <div>{content}</div>;
	return (
		<Link
			to="/tabs/stats"
			aria-label={`${tile.label} ${tile.value}, open stats`}
			className="block text-foreground no-underline"
		>
			{content}
		</Link>
	);
}

function StatsTab({ view, mode, name }: { view: ProfileView; mode: Mode; name: string }) {
	const { stats, selectedStats } = view.sections;
	const medals = knownMilestones(view.sections.milestones?.reached);
	// The streak leads to the Stats tab only on one's own profile; a friend's has no page.
	const isOwn = mode === "own";
	// The owner sees every stat; a friend and the preview only the selection. Older servers send only `stats`.
	const tiles =
		!isOwn && selectedStats ? selectedStatTiles(selectedStats) : stats ? statTiles(stats) : [];
	if (tiles.length === 0 && medals.length === 0) {
		return <EmptyText>{name} doesn't show their reading stats.</EmptyText>;
	}
	return (
		<>
			{tiles.length > 0 && (
				<SocialSection
					title="Reading stats"
					action={
						isOwn ? (
							<Link to="/tabs/stats" className={SECTION_ACTION}>
								Open stats
								<ChevronRight className="size-4" />
							</Link>
						) : undefined
					}
				>
					<div className="grid grid-cols-2 gap-3">
						{tiles.map((tile) => (
							<StatCell key={tile.label} tile={tile} linksToStats={isOwn && !!tile.isStreak} />
						))}
					</div>
				</SocialSection>
			)}
			{medals.length > 0 && (
				<SocialSection title="Milestones">
					<MedalGrid reached={medals} />
				</SocialSection>
			)}
		</>
	);
}

function ProfileContent({
	view,
	isPreview,
	tab,
	onTabChange,
}: {
	view: ProfileView;
	isPreview: boolean;
	tab: ProfileTab;
	onTabChange: (tab: ProfileTab) => void;
}) {
	const isOnline = useIsOnline();
	const remove = useRemoveFriend();
	const block = useBlockUser();
	const relationships = useRelationships();
	const reads = useBuddyReads();
	const [isMenuOpen, setIsMenuOpen] = useState(false);
	const [isPickerOpen, setIsPickerOpen] = useState(false);
	const [confirm, setConfirm] = useState<"remove" | "block" | null>(null);
	const [reportTarget, setReportTarget] = useState<ReportTarget | null>(null);
	const { identity, relation } = view.header;
	const mode: Mode = isPreview ? "preview" : relation === "self" ? "own" : "friend";
	const onError = (err: unknown) => toast.error(socialErrorMessage(err));

	const friendCount = mode === "own" ? relationships.data?.friends.length : view.friendCount;
	const buddyReadCount =
		mode === "own"
			? reads.data?.length
			: mode === "friend" && reads.data
				? buddyReadsWith(reads.data, identity.userId).length
				: undefined;

	const menuItems: ActionSheetItem[] = [
		{
			label: "Remove friend",
			icon: UserMinus,
			disabled: !isOnline,
			onSelect: () => setConfirm("remove"),
		},
		{
			label: "Report",
			icon: Flag,
			onSelect: () =>
				setReportTarget({ type: "profile", userId: identity.userId, name: identity.name }),
		},
		{
			label: "Block",
			icon: Ban,
			destructive: true,
			disabled: !isOnline,
			onSelect: () => setConfirm("block"),
		},
	];

	return (
		<>
			<ProfileHeader
				view={view}
				mode={mode}
				onStartBuddyRead={() => setIsPickerOpen(true)}
				onMore={() => setIsMenuOpen(true)}
			/>

			{/* The server leaves out bio and sections entirely when the profile is private. */}
			{view.bio === undefined && <PrivateNotice name={identity.name} mode={mode} />}

			<Tabs
				value={tab}
				onValueChange={(value) => isProfileTab(value) && onTabChange(value)}
				className="mt-4"
			>
				<TabsList
					variant="line"
					className="w-full justify-start overflow-x-auto overflow-y-hidden [scrollbar-width:none]"
				>
					<TabsTrigger value="books" className="flex-auto px-2">
						Books
					</TabsTrigger>
					<TabsTrigger value="friends" className="flex-auto px-2">
						Friends
						<TabCount n={friendCount} />
					</TabsTrigger>
					<TabsTrigger value="buddy-reads" className="flex-auto px-2">
						Buddy reads
						<TabCount n={buddyReadCount} />
					</TabsTrigger>
					<TabsTrigger value="stats" className="flex-auto px-2">
						Stats
					</TabsTrigger>
				</TabsList>
				<TabsContent value="books">
					<BooksTab view={view} name={identity.name} />
					<ProfileHighlights
						highlights={view.sections.highlights}
						isOwn={mode === "own"}
						onReport={
							mode === "friend"
								? (h) =>
										setReportTarget({
											type: "profile_highlight",
											userId: identity.userId,
											name: identity.name,
											subjectId: h.highlightId,
										})
								: undefined
						}
					/>
				</TabsContent>
				<TabsContent value="friends">
					{mode === "own" ? (
						<OwnFriendsTab />
					) : (
						<FriendFriendsTab view={view} name={identity.name} />
					)}
				</TabsContent>
				<TabsContent value="buddy-reads">
					{mode === "own" ? (
						<OwnBuddyReadsTab onStart={() => setIsPickerOpen(true)} />
					) : (
						<FriendBuddyReadsTab friend={identity} mode={mode} />
					)}
				</TabsContent>
				<TabsContent value="stats">
					<StatsTab view={view} mode={mode} name={identity.name} />
				</TabsContent>
			</Tabs>

			<StartBuddyReadPicker
				isOpen={isPickerOpen}
				onClose={() => setIsPickerOpen(false)}
				inviteeIds={mode === "friend" ? [identity.userId] : undefined}
			/>
			<ActionSheet
				open={isMenuOpen}
				onOpenChange={setIsMenuOpen}
				title={identity.name}
				items={menuItems}
			/>
			<ReportSheet target={reportTarget} onClose={() => setReportTarget(null)} />
			<ConfirmDialog
				open={confirm !== null}
				onOpenChange={(open) => !open && setConfirm(null)}
				title={confirm === "remove" ? `Remove ${identity.name}?` : `Block ${identity.name}?`}
				description={
					confirm === "remove"
						? "You disappear from each other's friend lists. They are not notified."
						: "Ends the friendship and stops any further contact in both directions. They are not notified. You can unblock later from Blocked users."
				}
				confirmLabel={confirm === "remove" ? "Remove" : "Block"}
				destructive
				onConfirm={() => {
					if (confirm === "remove") remove.mutate(identity.userId, { onError });
					else if (confirm === "block") block.mutate(identity.userId, { onError });
				}}
			/>
		</>
	);
}

function isNotFound(err: unknown): boolean {
	return err instanceof AuthedFetchError && err.status === 404;
}

function ProfileBody({
	userId,
	isPreview,
	tab,
	onTabChange,
}: {
	userId: string;
	isPreview: boolean;
	tab: ProfileTab;
	onTabChange: (tab: ProfileTab) => void;
}) {
	const view = useProfileView(userId, { asFriend: isPreview });
	if (view.isPending) return <Spinner />;
	if (view.isError) {
		if (isNotFound(view.error)) {
			return (
				<div
					className={cn(
						CARD_SURFACE,
						"mt-2 flex flex-col items-center gap-3 px-4 py-8 text-center",
					)}
				>
					<UserRound className="size-8 text-muted-foreground" />
					<p className="text-muted-foreground text-sm">This profile isn't available.</p>
					<Button asChild variant="outline" size="sm">
						<Link to="/tabs/social">Back to Social</Link>
					</Button>
				</div>
			);
		}
		return (
			<OfflineNotice onRetry={() => void view.refetch()}>
				Can't load this profile right now.
			</OfflineNotice>
		);
	}
	return (
		<ProfileContent view={view.data} isPreview={isPreview} tab={tab} onTabChange={onTabChange} />
	);
}

export default function ProfilePage({
	userId,
	isPreview,
	tab = "books",
	onTabChange,
}: {
	userId: string;
	isPreview: boolean;
	tab?: ProfileTab;
	onTabChange: (tab: ProfileTab) => void;
}) {
	return (
		<div className="bg-background">
			<PageHeader
				width="text"
				title={isPreview ? "Profile preview" : "Profile"}
				icon={isPreview ? Eye : Users}
				backTo="/tabs/social"
			/>
			<PageBody width="text">
				<SocialGate returnTo={`/tabs/social/profile/${encodeURIComponent(userId)}`}>
					<ProfileBody userId={userId} isPreview={isPreview} tab={tab} onTabChange={onTabChange} />
				</SocialGate>
			</PageBody>
		</div>
	);
}
