import type { DiscussionItem } from "@lesefluss/core";
import { type RefObject, useState } from "react";
import {
	CommentComposerSheet,
	type CommentSelection,
	DiscussionThreadSheet,
	ShareHighlightSheet,
} from "@/components/social/discussion-sheets";
import { useSyncContext } from "@/contexts/sync-context-value";
import { useTheme } from "@/contexts/theme-context";
import type { Book, Highlight } from "@/services/db/schema";
import { focusBack } from "./focus-back";

export type HighlightShare = { highlight: Highlight; text: string };

export type SelectionDiscussion = {
	/** Undefined outside a running buddy read, so the toolbar offers neither. */
	onComment?(selection: CommentSelection): void;
	onShare?(share: HighlightShare): void;
};

type Thread = { items: DiscussionItem[] | null; close(): void };

/**
 * The classic thread, composer and share sheets, held here rather than in the
 * selection toolbar, which unmounts as the selection ends. Closing one gives
 * the focus back to the text.
 */
export function useDiscussionSheets(
	book: Book,
	buddyReadId: string | null,
	thread: Thread,
	hostRef: RefObject<HTMLElement | null>,
) {
	const { syncNow } = useSyncContext();
	const { theme } = useTheme();
	const [comment, setComment] = useState<CommentSelection | null>(null);
	const [share, setShare] = useState<HighlightShare | null>(null);
	const onCloseAutoFocus = (event: Event) => focusBack(event, hostRef.current, null);
	const shared = { theme, onCloseAutoFocus };
	const sheets = buddyReadId && (
		<>
			<DiscussionThreadSheet
				buddyReadId={buddyReadId}
				items={thread.items}
				onClose={thread.close}
				{...shared}
			/>
			<CommentComposerSheet
				buddyReadId={buddyReadId}
				contentRev={book.contentRev}
				selection={comment}
				onClose={() => setComment(null)}
				{...shared}
			/>
			<ShareHighlightSheet
				buddyReadId={buddyReadId}
				highlight={share?.highlight ?? null}
				text={share?.text ?? ""}
				syncNow={syncNow}
				onClose={() => setShare(null)}
				{...shared}
			/>
		</>
	);
	const selection: SelectionDiscussion = buddyReadId
		? { onComment: setComment, onShare: setShare }
		: {};
	return { sheets, selection };
}
