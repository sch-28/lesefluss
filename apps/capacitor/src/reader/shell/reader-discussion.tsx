import { type RefObject, useEffect, useMemo, useState } from "react";
import { DiscussionThreadSheet } from "@/components/social/discussion-sheets";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import { useIsForeground } from "@/hooks/use-is-foreground";
import { DiscussionTicks, useRunningBuddyRead } from "@/pages/reader/buddy-read-markers";
import type { Book } from "@/services/db/schema";
import {
	useDiscussion,
	useRefetchDiscussionAsYouRead,
} from "@/services/social/buddy-read-discussion";
import { useIsOnline } from "@/services/social/cache";
import { pushSync } from "@/services/sync";
import { useDiscussionPlaces } from "./discussion-places";
import { focusBack } from "./focus-back";
import { type ProgressExtras, useProgressExtras } from "./progress-label";
import type { ReaderSession } from "./reader-session";
import type { LayoutView } from "./use-layout-view";

type ExtrasInput = Parameters<typeof useProgressExtras>[0];
type Input = Omit<ExtrasInput, "controller" | "wordCount" | "running"> & {
	session: ReaderSession | null;
	view: LayoutView | null;
	hostRef: RefObject<HTMLElement | null>;
};

/**
 * The running buddy read, resolved once for the progress bar's extras and its
 * discussion: the ticks, the markers in the text, the thread sheet, and the
 * refetch as the reader's saves pass where hidden items unlock. Nothing here
 * moves the position.
 */
export function useReaderDiscussion({ session, view, hostRef, ...input }: Input) {
	const { isLoggedIn } = useSyncContext();
	const running = useRunningBuddyRead(input.book.originKey ?? null, isLoggedIn);
	const model = session?.renderer.model;
	const wordCount = model?.wordChars.length ?? 0;
	const discussion = useDiscussionThreads(input.book, running?.id ?? null, session);
	const places = useDiscussionPlaces({
		items: discussion.items,
		model,
		view,
		hasText: input.mode !== "rsvp",
		openThread: discussion.openThread,
	});
	const extras = useProgressExtras({
		...input,
		controller: session?.controller,
		wordCount,
		running,
	});
	const progress: ProgressExtras = {
		...extras,
		ticks: <DiscussionTicks ticks={places.ticks} />,
	};
	const { theme } = useTheme();
	const ui = running && (
		<>
			{places.buttons}
			<DiscussionThreadSheet
				buddyReadId={running.id}
				items={discussion.threadItems}
				onClose={() => discussion.openThread(null)}
				theme={theme}
				onCloseAutoFocus={(event) => focusBack(event, hostRef.current, null)}
			/>
		</>
	);
	return { progress, discussion: { openThread: discussion.openThread, ui, tap: places.tap } };
}

function useDiscussionThreads(
	book: Book,
	buddyReadId: string | null,
	session: ReaderSession | null,
) {
	const isOnline = useIsOnline();
	const query = useDiscussion(buddyReadId, {
		poll: useIsForeground() && isOnline,
		contentRev: book.contentRev,
	});
	const refetchAsYouRead = useRefetchDiscussionAsYouRead(buddyReadId, query, isOnline, pushSync);
	useEffect(() => session?.onWritten(refetchAsYouRead), [session, refetchAsYouRead]);
	const [threadIds, openThread] = useState<string[] | null>(null);
	const items = query.data?.items;
	// From the live query, so a reply or reaction made in the open sheet shows up.
	const threadItems = useMemo(
		() => (threadIds ? (items ?? []).filter((i) => threadIds.includes(i.id)) : null),
		[threadIds, items],
	);
	return { items, threadItems, openThread };
}
