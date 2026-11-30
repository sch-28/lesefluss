import {
	type DiscussionComment,
	type DiscussionPage,
	POSITIONS_PER_PAGE,
	type SocialIdentity,
} from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { IconButton } from "@lesefluss/ui/icon-button";
import { Lock, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
	DiscussionThreadSheet,
	PageCommentComposerSheet,
} from "@/components/social/discussion-sheets";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import { useIsForeground } from "@/hooks/use-is-foreground";
import { useBookBuddyRead } from "@/pages/library/book-buddy-read";
import type { Book } from "@/services/db/schema";
import {
	useDiscussion,
	useRefetchDiscussionAsYouRead,
} from "@/services/social/buddy-read-discussion";
import { useIsOnline } from "@/services/social/cache";
import { pushSync } from "@/services/sync";
import type { PagePin, PinLayerInput, PinSpot } from "../pages/page-pins";
import type { ReaderSession } from "./reader-session";

const nameOf = (who: SocialIdentity | null | undefined) =>
	who?.name || (who ? `@${who.handle}` : "");

/** One pin per top-level comment with a spot; the server already left out the pages not reached yet. */
export function pinsOf(items: DiscussionPage["items"] | undefined): PagePin[] {
	const pins: PagePin[] = [];
	for (const item of items ?? []) {
		if (item.kind !== "comment" || !item.pin) continue;
		pins.push({ ...item.pin, id: item.id, count: 1 + item.replies.length, label: pinLabel(item) });
	}
	return pins;
}

function pinLabel(item: DiscussionComment) {
	const by = item.removed ? "A removed comment" : `Comment by ${nameOf(item.author)}`;
	const replies = item.replies.length;
	return replies === 0 ? by : `${by}, ${replies} ${replies === 1 ? "reply" : "replies"}`;
}

/** "Anna is on page 18" for each member ahead whose comments are still hidden here. */
export function aheadLine(ahead: DiscussionPage["ahead"]): string | null {
	const named = (ahead ?? []).filter((a) => nameOf(a.author));
	if (named.length === 0) return null;
	const parts = named.map(
		(a, i) =>
			`${nameOf(a.author)}${i === 0 ? " is" : ""} on page ${Math.floor(a.furthestWord / POSITIONS_PER_PAGE) + 1}`,
	);
	return `${parts.join(", ")}.`;
}

/** The last page on screen: a double page's second page counts as reached. */
export const throughPageOf = (shownPages: readonly number[]) =>
	shownPages.length > 0 ? Math.max(...shownPages) : undefined;

/** The position a save reports, raised to the start of the last page on screen. */
export const reachedWordOf = (word: number, throughPage: number | undefined) =>
	Math.max(word, (throughPage ?? 0) * POSITIONS_PER_PAGE);

type Input = {
	book: Book;
	session: Pick<ReaderSession, "onWritten"> | null;
	/** The pages on screen, both of a double page; empty while none is. A strip adds the rest of its pages on screen through the pins. */
	shownPages: readonly number[];
};

// The page's surface button that opened the composer is gone once placing ends.
function backToCommentButton(event: Event) {
	const button = document.querySelector<HTMLElement>("[data-page-comment-button]");
	if (!button) return;
	event.preventDefault();
	button.focus();
}

/**
 * A page book's buddy-read comments: pins on the pages this reader reached, a
 * header button that arms the next tap on a page as the comment's spot, and a
 * card naming what is still ahead. Only reads the position; placing never
 * moves or saves it.
 */
export function usePageDiscussion({ book, session, shownPages }: Input) {
	const { isLoggedIn } = useSyncContext();
	// A member who joined with her own file of the book has another origin than the read.
	const running = useBookBuddyRead(book, isLoggedIn);
	const buddyReadId = running?.id ?? null;
	const isOnline = useIsOnline();
	const [stripPages, setStripPages] = useState<readonly number[]>([]);
	const throughPage = throughPageOf([...shownPages, ...stripPages]);
	const query = useDiscussion(buddyReadId, {
		poll: useIsForeground() && isOnline,
		shownThroughPage: throughPage,
	});
	const refetchAsYouRead = useRefetchDiscussionAsYouRead(buddyReadId, query, isOnline, pushSync);
	const throughRef = useRef(throughPage);
	throughRef.current = throughPage;
	useEffect(
		() => session?.onWritten((word) => refetchAsYouRead(reachedWordOf(word, throughRef.current))),
		[session, refetchAsYouRead],
	);
	const [isPlacing, setIsPlacing] = useState(false);
	const [spot, setSpot] = useState<PinSpot | null>(null);
	const [threadId, setThreadId] = useState<string | null>(null);
	const [gateClosedAt, setGateClosedAt] = useState<number | null>(null);
	useEffect(() => {
		if (!isPlacing) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setIsPlacing(false);
		};
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [isPlacing]);
	const items = query.data?.items;
	const pinList = useMemo(() => pinsOf(items), [items]);
	const threadItems = useMemo(
		() => (threadId ? (items ?? []).filter((i) => i.id === threadId) : null),
		[threadId, items],
	);
	const { theme } = useTheme();
	if (!buddyReadId) return { header: null, pins: null, ui: null };

	const place = (at: PinSpot) => {
		setIsPlacing(false);
		setSpot(at);
	};
	const pins: Omit<PinLayerInput, "rotation"> = {
		pins: pinList,
		onOpen: setThreadId,
		onPlace: isPlacing ? place : null,
		draft: spot,
		onShownPages: setStripPages,
	};
	const hidden = query.data?.hiddenAhead ?? 0;
	const ahead = aheadLine(query.data?.ahead);
	const ui = (
		<>
			{isPlacing && (
				<div className="pointer-events-none absolute inset-x-4 bottom-20 z-10 flex justify-center">
					<div
						role="status"
						className="flex items-center gap-2 rounded-full bg-background/95 px-3 py-1.5 text-foreground text-xs shadow-sm ring-1 ring-border"
						data-testid="page-comment-placing"
					>
						<Plus aria-hidden className="size-4" />
						<span>Tap a spot on the page to comment</span>
						<Button
							variant="ghost"
							size="sm"
							className="pointer-events-auto px-2 font-semibold"
							onClick={() => setIsPlacing(false)}
						>
							Cancel
						</Button>
					</div>
				</div>
			)}
			{!isPlacing && hidden > 0 && gateClosedAt !== hidden && (
				<div
					className="absolute inset-x-6 bottom-20 z-10 mx-auto flex max-w-md items-start gap-3 rounded-xl bg-background/95 p-3 text-foreground text-sm shadow-sm ring-1 ring-border"
					data-testid="page-comment-gate"
				>
					<Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
					<div className="min-w-0 flex-1">
						<div className="font-semibold">
							{hidden} {hidden === 1 ? "comment" : "comments"} on later pages
						</div>
						<div className="text-muted-foreground">
							{ahead ? `${ahead} ` : ""}Comments show on each page once you reach it.
						</div>
					</div>
					<IconButton aria-label="Hide" onClick={() => setGateClosedAt(hidden)}>
						<X />
					</IconButton>
				</div>
			)}
			<DiscussionThreadSheet
				buddyReadId={buddyReadId}
				items={threadItems}
				onClose={() => setThreadId(null)}
				theme={theme}
			/>
			<PageCommentComposerSheet
				buddyReadId={buddyReadId}
				spot={spot}
				onClose={() => setSpot(null)}
				theme={theme}
				onCloseAutoFocus={backToCommentButton}
			/>
		</>
	);
	return { header: { isPlacing, toggle: () => setIsPlacing((on) => !on) }, pins, ui };
}
