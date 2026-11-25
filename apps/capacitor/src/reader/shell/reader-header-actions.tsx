import { IconButton } from "@lesefluss/ui/icon-button";
import { useRouter } from "@tanstack/react-router";
import AppearancePopover from "@/pages/reader/appearance-popover";
import type { HeaderProps } from "./reader-header";
import { WordActions } from "./word-actions";

/** The classic reader's header icons; a view without words keeps only Aa. */
export function ReaderHeaderActions({ isReady, words, appearance, fold }: HeaderProps) {
	const router = useRouter();
	return (
		<>
			<AppearancePopover
				open={appearance.isOpen}
				onOpenChange={appearance.setOpen}
				hasTextRows={!!words}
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
		</>
	);
}
