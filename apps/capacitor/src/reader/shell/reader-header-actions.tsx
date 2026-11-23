import { HeaderAction } from "@lesefluss/ui/header-action";
import { useRouter } from "@tanstack/react-router";
import { BookOpenText, Headphones, Pause, Zap } from "lucide-react";
import { withKey } from "@/commands/keys";
import { useCommandKey } from "@/commands/registry";
import AppearancePopover from "@/pages/reader/appearance-popover";
import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import type { HeaderProps } from "./reader-header";
import type { Playback } from "./use-playback";

export const listenLabel = (playback: Playback) =>
	playback.voice.status === "playing" ? "Pause listening" : "Listen";
export const rsvpLabel = (playback: Playback) =>
	playback.rsvp ? "Switch to standard reader" : "Switch to RSVP reader";

/** The classic reader's header icons. */
export function ReaderHeaderActions({
	isReady,
	playback,
	appearance,
	bookmark,
	fold,
}: HeaderProps) {
	const router = useRouter();
	const listenKey = useCommandKey("listen.toggle");
	const rsvpKey = useCommandKey("reader.rsvp-toggle");
	const { voice, rsvp } = playback;
	return (
		<>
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
			{IS_READ_ALOUD_SUPPORTED && !fold.isNarrow && !rsvp && (
				<HeaderAction
					aria-label={listenLabel(playback)}
					title={withKey(listenLabel(playback), listenKey)}
					disabled={!isReady}
					className={voice.status !== "off" ? "text-primary" : undefined}
					onClick={() => void voice.toggle()}
				>
					{voice.status === "playing" ? <Pause /> : <Headphones />}
				</HeaderAction>
			)}
			{!fold.isTight && (
				<HeaderAction
					aria-label={rsvpLabel(playback)}
					title={withKey(rsvpLabel(playback), rsvpKey)}
					disabled={!isReady}
					className={rsvp ? "text-primary" : undefined}
					onClick={rsvp ? playback.exitRsvp : playback.enterRsvp}
				>
					{rsvp ? <BookOpenText /> : <Zap />}
				</HeaderAction>
			)}
			{!fold.isNarrow && (
				<BookmarkRibbon
					isOnScreen={bookmark.isOnScreen}
					disabled={!isReady}
					onToggle={bookmark.toggle}
				/>
			)}
		</>
	);
}
