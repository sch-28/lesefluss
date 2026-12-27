import { highlightSnippet, isSyncEligible, type OwnHighlightShare } from "@lesefluss/core";
import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { DrawerDescription, DrawerFooter, DrawerTitle } from "@lesefluss/ui/drawer";
import { Switch } from "@lesefluss/ui/switch";
import { useNavigate } from "@tanstack/react-router";
import {
	ArrowLeft,
	AtSign,
	BookOpenText,
	Check,
	EyeOff,
	Loader2,
	LogIn,
	RotateCw,
	Type,
	Users,
} from "lucide-react";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { useSyncContext } from "@/contexts/sync-context-value";
import { queryHooks } from "@/services/db/hooks";
import type { Book, Highlight } from "@/services/db/schema";
import { resolveHighlightText } from "@/services/highlight-text";
import {
	isOverSnippetCap,
	quoteAttribution,
	quoteCardData,
	quoteText,
} from "@/services/share-card/quote-card-data";
import { shareText } from "@/services/share-card/share";
import { useIsOnline } from "@/services/social/cache";
import { useOwnSocialProfile } from "@/services/social/profile";
import {
	highlightShareErrorMessage,
	useOwnHighlightShares,
	useServerSharesHighlights,
	useSharedHighlightIds,
	useShareProfileHighlight,
	useUnshareProfileHighlight,
} from "@/services/social/profile-highlights";
import { asksServerHighlightShares } from "@/services/sync/server-shares";
import { SharedHighlightQuote } from "../social/shared-highlight-quote";
import { toast } from "../toast";
import { friendsShareReach } from "./friends-share-reach";
import { ShareCardSheet } from "./share-card-sheet";

/** The highlight's text: stored, or taken from the local book for rows that predate the column. */
function useHighlightText(highlight: Highlight): { text: string | null; isLoading: boolean } {
	const [state, setState] = useState({ text: highlight.text, isLoading: !highlight.text });
	useEffect(() => {
		if (highlight.text) return setState({ text: highlight.text, isLoading: false });
		let isCurrent = true;
		void resolveHighlightText(highlight).then((text) => {
			if (isCurrent) setState({ text, isLoading: false });
		});
		return () => {
			isCurrent = false;
		};
	}, [highlight]);
	return state;
}

function SwitchRow({
	label,
	hint,
	checked,
	onChange,
	disabled,
}: {
	label: string;
	hint?: string;
	checked: boolean;
	onChange: (checked: boolean) => void;
	disabled?: boolean;
}) {
	const id = useId();
	return (
		<div className="flex items-center justify-between gap-3 text-sm">
			<span id={id} className="min-w-0">
				{label}
				{hint && <span className="block text-muted-foreground text-xs">{hint}</span>}
			</span>
			<Switch
				aria-labelledby={id}
				checked={checked}
				onCheckedChange={onChange}
				disabled={disabled}
			/>
		</div>
	);
}

export type FriendsShareBlock = {
	isLoggedIn: boolean;
	/** The own profile could not be loaded, so whether a handle exists is unknown. */
	isProfileFailed: boolean;
	hasHandle: boolean;
	isSuspended: boolean;
	isHighlightSyncOn: boolean;
	isBookSynced: boolean;
	isOnline: boolean;
	isOverCap: boolean;
	hasText: boolean;
	/** False only once a pull found a server without highlight sharing; true before any pull. */
	isServerSharing: boolean;
	/** The lookup of the account's shares failed, so whether this one is shared is not known. */
	isShareStateUnknown: boolean;
};

/** What about the highlight itself rules the friends share out, whatever the account can do. */
function highlightBlockReason(s: FriendsShareBlock): string | null {
	if (!s.hasText) return "This highlight has no text to share.";
	if (s.isOverCap) return "Only highlights up to 300 characters can be shared with friends.";
	if (!s.isBookSynced) return "This book stays on this device, so its highlights can't be shared.";
	return null;
}

/**
 * Why the friends share can't run here; null when it can. The highlight's own blocks come first,
 * so no account step is asked for a share that could not run after it (LESE-118.3).
 */
export function friendsShareBlockReason(s: FriendsShareBlock): string | null {
	const highlightBlock = highlightBlockReason(s);
	if (highlightBlock) return highlightBlock;
	if (!s.isLoggedIn) return "Sign in to share highlights with your friends.";
	if (s.isProfileFailed) return "Couldn't load your profile. Check your connection and try again.";
	if (!s.isServerSharing)
		return "Sharing highlights with friends isn't available on this server yet.";
	if (!s.hasHandle) return "Pick a handle in Social first to share with friends.";
	if (s.isSuspended) return "Sharing is suspended on your account for now.";
	if (!s.isHighlightSyncOn) return "Turn on highlight sync in Settings to share highlights.";
	if (!s.isOnline) return "You're offline. Sharing with friends needs a connection.";
	if (s.isShareStateUnknown)
		return "Couldn't check whether this highlight is shared. Try again later.";
	return null;
}

/** The account step that unblocks the friends share, when an account step is what blocks it. */
export function friendsShareFix(
	s: FriendsShareBlock,
): "sign_in" | "retry_profile" | "pick_handle" | null {
	if (highlightBlockReason(s)) return null;
	if (!s.isLoggedIn) return "sign_in";
	if (s.isProfileFailed) return "retry_profile";
	if (!s.isServerSharing) return null;
	if (!s.hasHandle) return "pick_handle";
	return null;
}

const FIXES = {
	sign_in: { label: "Sign in", icon: LogIn, to: "/tabs/settings/sync" },
	pick_handle: { label: "Pick a handle", icon: AtSign, to: "/tabs/social" },
	retry_profile: { label: "Try again", icon: RotateCw, to: null },
} as const;

function FriendsStep({
	highlight,
	text,
	title,
	author,
	block,
	fix,
	isOnline,
	reach,
	existing,
	onRetryProfile,
	isRetryingProfile,
	onBack,
	onDone,
}: {
	highlight: Highlight;
	text: string;
	title: string;
	author: string | null;
	block: string | null;
	fix: keyof typeof FIXES | null;
	isOnline: boolean;
	/** Null while the own profile is not loaded, which also blocks the share. */
	reach: ReturnType<typeof friendsShareReach> | null;
	existing: OwnHighlightShare | undefined;
	onRetryProfile: () => void;
	isRetryingProfile: boolean;
	onBack: () => void;
	onDone: () => void;
}) {
	const navigate = useNavigate();
	const share = useShareProfileHighlight();
	const unshare = useUnshareProfileHighlight();
	const [includeNote, setIncludeNote] = useState(existing?.includeNote ?? false);
	const [isSpoiler, setIsSpoiler] = useState(existing?.isSpoiler ?? false);
	const [error, setError] = useState<string | null>(null);
	const isBusy = share.isPending || unshare.isPending;
	const note = highlight.note?.trim() || null;
	const isChanged =
		!existing || existing.includeNote !== includeNote || existing.isSpoiler !== isSpoiler;

	const submit = () => {
		setError(null);
		share.mutate(
			{ highlight, text, includeNote: includeNote && !!note, isSpoiler, isShared: !!existing },
			{
				onSuccess: () => {
					toast.success(existing ? "Changes saved" : (reach?.sharedToast ?? "Shared"));
					onDone();
				},
				onError: (err) => setError(highlightShareErrorMessage(err)),
			},
		);
	};
	const remove = () => {
		setError(null);
		unshare.mutate(highlight.id, {
			onSuccess: () => {
				toast.success("No longer shared");
				onDone();
			},
			onError: (err) => setError(highlightShareErrorMessage(err)),
		});
	};

	const fixAction = fix ? FIXES[fix] : null;
	const leaveFor = (
		to: "/tabs/settings/social/visibility" | "/tabs/settings/sync" | "/tabs/social",
	) => {
		onDone();
		void navigate({ to });
	};
	const runFix = () => {
		if (!fixAction) return;
		if (!fixAction.to) return onRetryProfile();
		leaveFor(fixAction.to);
	};

	return (
		<>
			<div className="flex items-center gap-2 px-3 pt-2 pb-3">
				<Button variant="ghost" size="icon" aria-label="Back" onClick={onBack} disabled={isBusy}>
					<ArrowLeft />
				</Button>
				<DrawerTitle className="flex-1">Share with friends</DrawerTitle>
				{existing && (
					<span className="flex items-center gap-1 text-muted-foreground text-xs">
						<Check className="size-3.5" aria-hidden="true" />
						Shared
					</span>
				)}
				<DrawerDescription className="sr-only">
					Share this highlight with your friends.
				</DrawerDescription>
			</div>
			<div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5">
				{block ? (
					<p
						className="m-0 flex items-start gap-2 rounded-lg bg-muted px-3 py-3 font-medium text-sm"
						data-testid="friends-share-blocked"
					>
						<Users className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
						{block}
					</p>
				) : reach?.isVisible === false ? (
					<div
						className="flex flex-col gap-2 rounded-lg bg-muted px-3 py-3"
						data-testid="friends-share-hidden"
					>
						<p className="m-0 flex items-start gap-2 font-medium text-sm">
							<EyeOff className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
							{reach.text}
						</p>
						<Button
							variant="outline"
							className="self-start"
							disabled={isBusy}
							onClick={() => leaveFor("/tabs/settings/social/visibility")}
						>
							Change who sees it
						</Button>
					</div>
				) : (
					<p className="m-0 flex items-start gap-2 text-muted-foreground text-sm">
						<Users className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
						{reach?.text}
					</p>
				)}
				<SharedHighlightQuote
					key={String(isSpoiler)}
					snippet={highlightSnippet(text)}
					note={includeNote ? note : null}
					isSpoiler={isSpoiler}
					title={title}
					author={author}
				/>
				{note && (
					<SwitchRow
						label="Include my note"
						checked={includeNote}
						onChange={setIncludeNote}
						disabled={!!block}
					/>
				)}
				<SwitchRow
					label="Mark as spoiler"
					hint="Friends tap to reveal"
					checked={isSpoiler}
					onChange={setIsSpoiler}
					disabled={!!block}
				/>
				{error && (
					<p className="m-0 text-destructive text-sm" role="alert">
						{error}
					</p>
				)}
			</div>
			<DrawerFooter className="md:flex-row md:justify-end">
				{fixAction ? (
					<Button onClick={runFix} disabled={isRetryingProfile}>
						<fixAction.icon />
						<BusyLabel isBusy={isRetryingProfile} label={fixAction.label} busyLabel="Loading…" />
					</Button>
				) : (
					<Button disabled={!!block || isBusy || !isChanged} onClick={submit}>
						<BusyLabel
							isBusy={share.isPending}
							label={existing ? "Save changes" : "Share with friends"}
							busyLabel={existing ? "Saving…" : "Sharing…"}
						/>
					</Button>
				)}
				{existing && (
					<Button variant="outline" disabled={isBusy || !isOnline} onClick={remove}>
						<BusyLabel isBusy={unshare.isPending} label="Unshare" busyLabel="Unsharing…" />
					</Button>
				)}
			</DrawerFooter>
		</>
	);
}

function useFriendsShare(highlight: Highlight, book: Book | null | undefined) {
	const { isLoggedIn } = useSyncContext();
	const isOnline = useIsOnline();
	const profile = useOwnSocialProfile(isLoggedIn);
	const hasHandle = !!profile.data?.handle;
	const isProfileFailed = isLoggedIn && profile.isError && !profile.data;
	const serverSharing = useServerSharesHighlights();
	const shares = useOwnHighlightShares(isLoggedIn && hasHandle);
	const isShareLookupOn = isLoggedIn && hasHandle && asksServerHighlightShares(serverSharing);
	const { data: settings } = queryHooks.useSettings();
	const existing = shares.data?.shares.find((s) => s.highlightId === highlight.id);
	return {
		isLoggedIn,
		isProfileFailed,
		retryProfile: () => void profile.refetch(),
		isRetryingProfile: profile.isFetching,
		hasHandle,
		reach: profile.data ? friendsShareReach(profile.data, !!existing) : null,
		isOnline,
		isServerSharing: serverSharing !== false,
		isShareStateUnknown: isShareLookupOn && shares.isError && !shares.data,
		isHighlightSyncOn: settings?.syncHighlights ?? true,
		isBookSynced: !!book && !book.deleted && isSyncEligible(book),
		isSuspended: shares.data?.sharingSuspended ?? false,
		existing,
		isLoading:
			isLoggedIn &&
			(profile.isPending ||
				(hasHandle &&
					(serverSharing === undefined || (isShareLookupOn && shares.isPending && isOnline)))),
	};
}

/**
 * "Share highlight": the quote card first, and a second step that shares the
 * highlight with friends. Image and text never leave the device through the
 * server and work offline without an account. Mount it while a highlight is chosen.
 */
export function HighlightShareSheet({
	highlight,
	onClose,
	onBuddyRead,
}: {
	highlight: Highlight;
	onClose: () => void;
	/** Present while the book is in a buddy read: shares the highlight there once this sheet has closed. */
	onBuddyRead?: () => void;
}) {
	const { data: book, isPending: isBookPending } = queryHooks.useBook(highlight.bookId);
	const { data: series } = queryHooks.useSeries(book?.seriesId);
	const { data: cover = null } = queryHooks.useBookCover(highlight.bookId);
	const { text, isLoading } = useHighlightText(highlight);
	const [includeNote, setIncludeNote] = useState(false);
	const [step, setStep] = useState<"card" | "friends">("card");
	const closeRef = useRef<(() => void) | null>(null);
	const afterCloseRef = useRef<(() => void) | null>(null);
	const friends = useFriendsShare(highlight, book);
	const note = highlight.note?.trim() || null;
	const isOverCap = text !== null && isOverSnippetCap(text);
	const attribution = useMemo(
		() => (book ? quoteAttribution(book, book.seriesId ? series : null) : null),
		[book, series],
	);
	const card = useMemo(
		() =>
			text && attribution && !isOverCap
				? quoteCardData({ text, note, includeNote, attribution, cover })
				: null,
		[text, note, includeNote, attribution, cover, isOverCap],
	);
	const empty =
		isLoading || isBookPending
			? null
			: !book
				? "This highlight's book is no longer in your library."
				: !text
					? "This highlight has no text to show."
					: isOverCap
						? friends.existing
							? "This highlight is too long for an image. Share it as text instead."
							: "This highlight is too long for an image or a friends share (300 characters at most). Share it as text instead."
						: null;

	const sendText = async () => {
		if (!text || !attribution) return;
		try {
			const outcome = await shareText(quoteText({ text, note, includeNote, attribution }));
			if (outcome === "copied") toast.success("Copied to the clipboard");
			if (outcome !== "cancelled") closeRef.current?.();
		} catch {
			toast.error("Couldn't share the text");
		}
	};

	const blockState = { ...friends, hasText: !!text, isOverCap };
	const block = friendsShareBlockReason(blockState);

	let panel: ReactNode;
	if (step === "friends" && text && attribution) {
		panel = friends.isLoading ? (
			<div className="flex min-h-48 flex-1 items-center justify-center">
				<DrawerTitle className="sr-only">Share with friends</DrawerTitle>
				<Loader2 className="size-6 animate-spin text-muted-foreground" />
			</div>
		) : (
			<FriendsStep
				highlight={highlight}
				text={text}
				title={attribution.title}
				author={attribution.author}
				block={block}
				fix={friendsShareFix(blockState)}
				isOnline={friends.isOnline}
				reach={friends.reach}
				existing={friends.existing}
				onRetryProfile={friends.retryProfile}
				isRetryingProfile={friends.isRetryingProfile}
				onBack={() => setStep("card")}
				onDone={() => closeRef.current?.()}
			/>
		);
	}

	return (
		<ShareCardSheet
			card={card}
			onClose={() => {
				onClose();
				afterCloseRef.current?.();
			}}
			filename="lesefluss-highlight"
			title="Share highlight"
			description="An image or the text of this highlight to share, or share it with your friends."
			withHandle={false}
			empty={empty}
			shareLabel="Share as image"
			isImageOffered={!isOverCap}
			closeRef={closeRef}
			panel={panel}
			secondary={
				<>
					<Button
						variant={isOverCap ? "default" : "outline"}
						disabled={!text || !attribution}
						onClick={() => void sendText()}
					>
						<Type />
						Share as text
					</Button>
					<Button
						variant="outline"
						disabled={!text || !attribution || (isOverCap && !friends.existing)}
						onClick={() => setStep("friends")}
					>
						<Users />
						{friends.existing ? "Edit friends share" : "Share with friends"}
					</Button>
					{onBuddyRead && (
						<Button
							variant="outline"
							onClick={() => {
								afterCloseRef.current = onBuddyRead;
								closeRef.current?.();
							}}
						>
							<BookOpenText />
							Share in buddy read
						</Button>
					)}
				</>
			}
		>
			{note && (
				<SwitchRow label="Include my note" checked={includeNote} onChange={setIncludeNote} />
			)}
		</ShareCardSheet>
	);
}

/** The lists also render without the sync provider (their tests); signed out is the safe reading then. */
function useIsLoggedInIfSynced(): boolean {
	try {
		// biome-ignore lint/correctness/useHookAtTopLevel: called once on every render; the catch only covers a missing provider
		return useSyncContext().isLoggedIn;
	} catch {
		return false;
	}
}

/**
 * Opens the share sheet for a highlight from a list or toolbar; render `sheet`
 * where it outlives the trigger. With `listsShared`, `sharedIds` marks the
 * highlights already shared with friends.
 */
export function useHighlightShareSheet(listsShared = false) {
	const [chosen, setChosen] = useState<{ highlight: Highlight; onBuddyRead?: () => void } | null>(
		null,
	);
	const isLoggedIn = useIsLoggedInIfSynced();
	const sharedIds = useSharedHighlightIds(listsShared && isLoggedIn);
	return {
		open: (highlight: Highlight, onBuddyRead?: () => void) => setChosen({ highlight, onBuddyRead }),
		sharedIds,
		sheet: chosen && (
			<HighlightShareSheet
				key={chosen.highlight.id}
				highlight={chosen.highlight}
				onBuddyRead={chosen.onBuddyRead}
				onClose={() => setChosen(null)}
			/>
		),
	};
}
