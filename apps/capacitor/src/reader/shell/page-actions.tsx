import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";
import { AmbienceButton } from "./ambience-button";
import { DrawStartButton } from "./draw-header-actions";
import { PageCommentButton } from "./page-comment-button";
import type { HeaderProps } from "./reader-header";

type Props = Pick<HeaderProps, "isReady" | "pageBookmark" | "pageComment" | "drawing" | "fold">;

/** The header icons of a book shown as pages. */
export function PageActions({ isReady, pageBookmark, pageComment, drawing, fold }: Props) {
	return (
		<>
			{pageComment && <PageCommentButton control={pageComment} disabled={!isReady} />}
			{drawing && <DrawStartButton drawing={drawing} disabled={!isReady} />}
			{!fold.isNarrow && <AmbienceButton />}
			{pageBookmark && (
				<BookmarkRibbon
					isOnScreen={pageBookmark.isOnScreen}
					disabled={!isReady || !pageBookmark.toggle}
					onToggle={() => pageBookmark.toggle?.()}
				/>
			)}
		</>
	);
}
