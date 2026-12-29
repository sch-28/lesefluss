import { useRouter } from "@tanstack/react-router";
import AppearancePopover from "@/pages/reader/appearance-popover";
import { usePageLayout } from "@/services/page-layout";
import { ActionButton } from "./action-button";
import type { ReaderAction } from "./action-list";
import { CropRow } from "./crop-row";
import { FitRow } from "./fit-row";
import { usePageLookEntry } from "./page-look-rows";
import { DirectionRow, directionLabel, LayoutRow } from "./page-option-rows";
import type { HeaderProps } from "./reader-header";
import { RotationRow } from "./rotation-row";
import { SpreadRows } from "./spread-option-rows";
import { pageOptionsOf } from "./use-page-options";
import { useViewRow } from "./view-row";

type Props = Pick<HeaderProps, "book" | "words" | "appearance" | "isWide"> & {
	/** From left to right. */
	actions: readonly ReaderAction[];
};

/** The header icons. */
export function ReaderHeaderActions({ actions, ...props }: Props) {
	return actions.map((action) =>
		action.id === "appearance" ? (
			<AppearanceAction key={action.id} {...props} action={action} />
		) : (
			<ActionButton key={action.id} action={action} />
		),
	);
}

/** Aa and its panel; a view without words (a page book, a text PDF shown as Pages) keeps only its page rows. */
function AppearanceAction({
	book,
	words,
	appearance,
	isWide = false,
	action,
}: Omit<Props, "actions"> & { action: ReaderAction }) {
	const router = useRouter();
	const viewRow = useViewRow(book);
	const layout = usePageLayout(book.id);
	const isScroll = layout === "scroll";
	const isDouble = layout === "double";
	const pageLook = usePageLookEntry(book);
	return (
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
			anchor={<ActionButton action={action} isExpanded={appearance.isOpen} />}
		/>
	);
}
