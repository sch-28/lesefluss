import { IconButton } from "@lesefluss/ui/icon-button";
import { useRouter } from "@tanstack/react-router";
import AppearancePopover from "@/pages/reader/appearance-popover";
import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";
import { FitRow } from "./fit-row";
import type { HeaderProps } from "./reader-header";
import { useViewRow } from "./view-row";
import { WordActions } from "./word-actions";

/** The classic reader's header icons; a view without words keeps only Aa. */
export function ReaderHeaderActions({
	book,
	isReady,
	words,
	pageBookmark,
	appearance,
	fold,
}: HeaderProps) {
	const router = useRouter();
	const viewRow = useViewRow(book);
	return (
		<>
			<AppearancePopover
				open={appearance.isOpen}
				onOpenChange={appearance.setOpen}
				hasTextRows={!!words}
				viewRow={
					words ? (
						viewRow
					) : (
						<>
							{viewRow}
							<FitRow bookId={book.id} />
						</>
					)
				}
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
