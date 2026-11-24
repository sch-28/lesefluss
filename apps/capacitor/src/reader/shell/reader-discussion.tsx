import type { DiscussionItem } from "@lesefluss/core";
import { type RefObject, useEffect, useMemo, useState } from "react";
import { DiscussionThreadSheet } from "@/components/social/discussion-sheets";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import { useIsForeground } from "@/hooks/use-is-foreground";
import {
	type DiscussionTick,
	DiscussionTicks,
	useRunningBuddyRead,
} from "@/pages/reader/buddy-read-markers";
import type { Book } from "@/services/db/schema";
import {
	useDiscussion,
	useRefetchDiscussionAsYouRead,
} from "@/services/social/buddy-read-discussion";
import { useIsOnline } from "@/services/social/cache";
import { pushSync } from "@/services/sync";
import { focusBack } from "./focus-back";
import { type ProgressExtras, useProgressExtras } from "./progress-label";
import type { ReaderSession } from "./reader-session";

type ExtrasInput = Parameters<typeof useProgressExtras>[0];
type Input = Omit<ExtrasInput, "controller" | "wordCount" | "running"> & {
	session: ReaderSession | null;
	hostRef: RefObject<HTMLElement | null>;
};

/**
 * The running buddy read, resolved once for the progress bar's extras and its
 * discussion: the ticks, the thread sheet, and the refetch as the reader's
 * saves pass where hidden items unlock. Nothing here moves the position.
 */
export function useReaderDiscussion({ session, hostRef, ...input }: Input) {
	const { isLoggedIn } = useSyncContext();
	const running = useRunningBuddyRead(input.book.originKey ?? null, isLoggedIn);
	const wordCount = session?.renderer.model.wordChars.length ?? 0;
	const discussion = useDiscussionThreads(input.book, running?.id ?? null, wordCount, session);
	const extras = useProgressExtras({
		...input,
		controller: session?.controller,
		wordCount,
		running,
	});
	const progress: ProgressExtras = {
		...extras,
		ticks: <DiscussionTicks ticks={discussion.ticks} />,
	};
	const { theme } = useTheme();
	const sheets = running && (
		<DiscussionThreadSheet
			buddyReadId={running.id}
			items={discussion.threadItems}
			onClose={() => discussion.openThread(null)}
			theme={theme}
			onCloseAutoFocus={(event) => focusBack(event, hostRef.current, null)}
		/>
	);
	return { progress, discussion: { openThread: discussion.openThread, sheets } };
}

function useDiscussionThreads(
	book: Book,
	buddyReadId: string | null,
	wordCount: number,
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
	const ticks = useMemo((): DiscussionTick[] => {
		if (!items?.length || wordCount <= 0) return [];
		const byPercent = new Map<number, DiscussionItem[]>();
		for (const item of items) {
			const pct = Math.min(100, Math.round((item.startWord / wordCount) * 100));
			byPercent.set(pct, [...(byPercent.get(pct) ?? []), item]);
		}
		return [...byPercent].map(([percent, group]) => ({
			key: String(percent),
			percent,
			count: group.length,
			onTap: () => openThread(group.map((i) => i.id)),
		}));
	}, [items, wordCount]);
	return { ticks, threadItems, openThread };
}
