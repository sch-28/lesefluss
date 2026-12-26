import { IconButton } from "@lesefluss/ui/icon-button";
import { useRouter } from "@tanstack/react-router";
import AppearancePopover from "@/pages/reader/appearance-popover";
import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";
import { usePageLayout } from "@/services/page-layout";
import { CropRow } from "./crop-row";
import { DrawStartButton } from "./draw-header-actions";
import { FitRow } from "./fit-row";
import { PageCommentButton } from "./page-comment-button";
import { usePageLookEntry } from "./page-look-rows";
import { DirectionRow, directionLabel, LayoutRow } from "./page-option-rows";
import type { HeaderProps } from "./reader-header";
import { RotationRow } from "./rotation-row";
import { SpreadRows } from "./spread-option-rows";
import { pageOptionsOf } from "./use-page-options";
import { useViewRow } from "./view-row";
import { WordActions } from "./word-actions";

/** The header icons; a view without words (a page book, a text PDF shown as Pages) keeps only Aa and its page rows. */
export function ReaderHeaderActions({
	book,
	isReady,
	words,
	pageBookmark,
	pageComment,
	drawing,
	appearance,
	fold,
	isWide = false,
}: HeaderProps) {
	const router = useRouter();
	const viewRow = useViewRow(book);
	const layout = usePageLayout(book.id);
	const isScroll = layout === "scroll";
	const isDouble = layout === "double";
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
							<LayoutRow bookId={book.id} />
							<FitRow bookId={book.id} disabled={isScroll} />
						</>
					)
				}
				pageOptions={
					words ? null : (
						<>
							{!isDouble && !isScroll && <DirectionRow book={book} />}
							<RotationRow book={book} />
							<CropRow book={book} />
						</>
					)
				}
				pageOrder={
					!words && isDouble
						? {
								label: "Page order",
								summary: directionLabel(pageOptionsOf(book).direction),
								rows: (
									<>
										<DirectionRow book={book} />
										<SpreadRows book={book} />
									</>
								),
							}
						: null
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
			{!words && drawing && <DrawStartButton drawing={drawing} disabled={!isReady} />}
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
