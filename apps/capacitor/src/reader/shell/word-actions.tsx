import { IconButton } from "@lesefluss/ui/icon-button";
import { Bookmark, BookOpenText, Headphones, PictureInPicture, Search, Zap } from "lucide-react";
import { withKey } from "@/commands/keys";
import { useCommandKey } from "@/commands/registry";
import { closeMini, isMiniAvailable } from "@/pages/mini/open-mini";
import BookmarkRibbon from "@/pages/reader/bookmark-ribbon";
import type { ReaderMenuItem } from "@/pages/reader/more-menu";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import { AmbienceButton } from "./ambience-button";
import { autoScrollItems } from "./auto-scroll-controls";
import type { HeaderProps } from "./reader-header";
import type { Playback } from "./use-playback";

/** The controls of a view of words; page view has none of them. */
export type WordControls = {
	playback: Playback;
	bookmark: { isOnScreen: boolean; toggle: () => void };
	quickRsvp: { isAttached: boolean; open: () => void };
	onSearch: () => void;
};

/** The header's Listen opens and closes read-aloud as a whole; play and pause live in its controls. */
export const listenLabel = (playback: Playback) =>
	playback.voice.status === "off" ? "Listen" : "Stop listening";
const openOrCloseListening = ({ voice }: Playback) =>
	voice.status === "off" ? void voice.toggle() : voice.stop();
export const rsvpLabel = (playback: Playback) =>
	playback.rsvp ? "Switch to standard reader" : "Switch to RSVP reader";

/** Listen, RSVP and the bookmark ribbon in the header. */
export function WordActions({
	words: { playback, bookmark },
	isReady,
	fold,
}: {
	words: WordControls;
	isReady: boolean;
	fold: HeaderProps["fold"];
}) {
	const rsvpKey = useCommandKey("reader.rsvp-toggle");
	const { voice, rsvp } = playback;
	return (
		<>
			{IS_READ_ALOUD_SUPPORTED && !fold.isNarrow && !rsvp && (
				<IconButton
					aria-label={listenLabel(playback)}
					title={listenLabel(playback)}
					disabled={!isReady}
					className={voice.status !== "off" ? "text-primary" : undefined}
					onClick={() => openOrCloseListening(playback)}
				>
					<Headphones />
				</IconButton>
			)}
			{!fold.isNarrow && <AmbienceButton />}
			{!fold.isTight && (
				<IconButton
					aria-label={rsvpLabel(playback)}
					title={withKey(rsvpLabel(playback), rsvpKey)}
					disabled={!isReady}
					className={rsvp ? "text-primary" : undefined}
					onClick={rsvp ? playback.exitRsvp : playback.enterRsvp}
				>
					{rsvp ? <BookOpenText /> : <Zap />}
				</IconButton>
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

const when = (condition: boolean, item: ReaderMenuItem) => (condition ? [item] : []);

/** The ⋯ items of a view of words, with what the header folded into it. */
export function wordMenuItems(
	{ playback, bookmark, quickRsvp, onSearch }: WordControls,
	fold: HeaderProps["fold"],
	disabled: boolean,
): ReaderMenuItem[] {
	return [
		{
			label: "Search in book",
			icon: Search,
			commandId: "reader.search",
			onSelect: onSearch,
			disabled,
		},
		...when(fold.isTight, {
			label: rsvpLabel(playback),
			icon: playback.rsvp ? BookOpenText : Zap,
			commandId: "reader.rsvp-toggle",
			onSelect: playback.rsvp ? playback.exitRsvp : playback.enterRsvp,
			disabled,
		}),
		...when(fold.isNarrow, {
			label: bookmark.isOnScreen ? "Remove bookmark here" : "Bookmark here",
			icon: Bookmark,
			commandId: "reader.bookmark",
			onSelect: bookmark.toggle,
			disabled,
		}),
		...when(fold.isNarrow && IS_READ_ALOUD_SUPPORTED && !playback.rsvp, {
			label: listenLabel(playback),
			icon: Headphones,
			onSelect: () => openOrCloseListening(playback),
			disabled,
		}),
		...autoScrollItems(playback.autoScroll, disabled),
		...when(isMiniAvailable(), {
			label: quickRsvp.isAttached ? "Quick RSVP · on" : "Quick RSVP",
			icon: PictureInPicture,
			onSelect: quickRsvp.isAttached ? closeMini : quickRsvp.open,
			disabled,
		}),
	];
}
