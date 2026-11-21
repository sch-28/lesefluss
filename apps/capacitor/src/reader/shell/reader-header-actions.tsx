import { HeaderAction } from "@lesefluss/ui/header-action";
import { useRouter } from "@tanstack/react-router";
import { ListTree, Maximize, Minimize, Search } from "lucide-react";
import AppearancePopover from "@/pages/reader/appearance-popover";
import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";

type Props = {
	isReady: boolean;
	onSearch: () => void;
	onContents: () => void;
	appearance: { isOpen: boolean; setOpen: (open: boolean) => void };
	bookmark: { isOnScreen: boolean; toggle: () => void };
	fullscreen: { isOn: boolean; toggle: () => void } | null;
};

export function ReaderHeaderActions({
	isReady,
	onSearch,
	onContents,
	appearance,
	bookmark,
	fullscreen,
}: Props) {
	const router = useRouter();
	return (
		<>
			<HeaderAction
				aria-label="Search in book"
				title="Search in book"
				disabled={!isReady}
				onClick={onSearch}
			>
				<Search />
			</HeaderAction>
			<HeaderAction
				aria-label="Contents and annotations"
				title="Contents and annotations"
				disabled={!isReady}
				onClick={onContents}
			>
				<ListTree />
			</HeaderAction>
			<AppearancePopover
				open={appearance.isOpen}
				onOpenChange={appearance.setOpen}
				onOpenAllSettings={() => {
					appearance.setOpen(false);
					router.navigate({ href: "/tabs/settings/reader" });
				}}
				anchor={
					<HeaderAction
						aria-label="Appearance"
						title="Appearance"
						aria-expanded={appearance.isOpen}
						onClick={() => appearance.setOpen(!appearance.isOpen)}
					>
						<span aria-hidden className="font-semibold text-base leading-none">
							Aa
						</span>
					</HeaderAction>
				}
			/>
			<BookmarkRibbon
				isOnScreen={bookmark.isOnScreen}
				disabled={!isReady}
				onToggle={bookmark.toggle}
			/>
			{fullscreen && (
				<HeaderAction
					className="max-sm:hidden"
					aria-label={fullscreen.isOn ? "Leave fullscreen" : "Fullscreen"}
					title={fullscreen.isOn ? "Leave fullscreen" : "Fullscreen"}
					aria-pressed={fullscreen.isOn}
					onClick={fullscreen.toggle}
				>
					{fullscreen.isOn ? <Minimize /> : <Maximize />}
				</HeaderAction>
			)}
		</>
	);
}
