import { IconButton } from "@lesefluss/ui/icon-button";
import { useRouter } from "@tanstack/react-router";
import AppearancePopover from "@/pages/reader/appearance-popover";
import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";
import { isPageBook } from "@/services/page-books";
import { usePageLayout } from "@/services/page-layout";
import { FitRow } from "./fit-row";
import { PageCommentButton } from "./page-comment-button";
import { usePageLookEntry } from "./page-look-rows";
import { DirectionRow, LayoutRow } from "./page-option-rows";
import type { HeaderProps } from "./reader-header";
import { RotationRow } from "./rotation-row";
import { SpreadRows } from "./spread-option-rows";
import { useViewRow } from "./view-row";
import { WordActions } from "./word-actions";

/** The classic reader's header icons; a view without words keeps only Aa. */
export function ReaderHeaderActions({
	book,
	isReady,
	words,
	pageBookmark,
	pageComment,
	appearance,
	fold,
	isWide = false,
}: HeaderProps) {
	const router = useRouter();
	const viewRow = useViewRow(book);
	const isPages = isPageBook(book);
	const layout = usePageLayout(book.id);
	const isScroll = layout === "scroll";
	const pageLook = usePageLookEntry(book);
	return (
		<>
			<AppearancePopover
				open={appearance.isOpen}
				onOpenChange={appearance.setOpen}
				hasTextRows={!!words}
				hasLayoutView={isWide}
				viewRow={
					words ? (
						viewRow
					) : (
						<>
							{viewRow}
							{!(isPages && isScroll) && <FitRow bookId={book.id} />}
							{isPages && <LayoutRow bookId={book.id} />}
						</>
					)
				}
				pageOptions={
					words ? null : (
						<>
							{isPages && <DirectionRow book={book} />}
							{isPages && layout === "double" && <SpreadRows book={book} />}
							<RotationRow book={book} />
						</>
					)
				}
				pageLook={words ? null : pageLook}
				onOpenAllSettings={() => {
					appearance.setOpen(false);
					router.navigate({ href: "/tabs/settings/reader" });
				}}
				anchor={
					<IconButton
						aria-label="Appearance"
						title="Appearance"
						aria-expanded={appearance.isOpen}
						onClick={() => appearance.setOpen(!appearance.isOpen)}
					>
						<span aria-hidden className="font-semibold text-base leading-none">
							Aa
						</span>
					</IconButton>
				}
			/>
			{words && <WordActions words={words} isReady={isReady} fold={fold} />}
			{!words && pageComment && <PageCommentButton control={pageComment} disabled={!isReady} />}
			{!words && pageBookmark && (
				<BookmarkRibbon
					isOnScreen={pageBookmark.isOnScreen}
					disabled={!isReady || !pageBookmark.toggle}
					onToggle={() => pageBookmark.toggle?.()}
				/>
			)}
		</>
	);
}
