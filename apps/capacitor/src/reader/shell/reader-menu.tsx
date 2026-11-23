import { useRouter } from "@tanstack/react-router";
import {
	Bookmark,
	BookOpen,
	BookOpenText,
	BookText,
	ExternalLink,
	Headphones,
	ListTree,
	Maximize,
	Minimize,
	PictureInPicture,
	Search,
	Settings2,
	Zap,
} from "lucide-react";
import { useContext } from "react";
import { ManageBookContext } from "@/contexts/manage-book-context";
import { closeMini, isMiniAvailable } from "@/pages/mini/open-mini";
import { type ReaderMenuItem, ReaderMoreMenu } from "@/pages/reader/more-menu";
import { externalSourceUrl } from "@/services/catalog/client";
import { queryHooks } from "@/services/db/hooks";
import { setNewReaderOn } from "@/services/reader-labs";
import { providerLabel } from "@/services/serial-scrapers";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import { openLink } from "@/utils/open-link";
import type { HeaderProps } from "./reader-header";
import { listenLabel, rsvpLabel } from "./reader-header-actions";

const when = (condition: boolean, item: ReaderMenuItem) => (condition ? [item] : []);

/** The classic reader's ⋯ with the same items, plus the way back to the classic reader. */
export function ReaderMenu(props: HeaderProps) {
	const { book, playback, fold, fullscreen, quickRsvp } = props;
	const disabled = !props.isReady;
	const router = useRouter();
	const manageBook = useContext(ManageBookContext);
	const { data: series } = queryHooks.useSeries(book.seriesId);
	const sourceUrl =
		book.chapterSourceUrl ??
		book.sourceUrl ??
		(book.catalogId ? externalSourceUrl(book.catalogId) : null);
	const items: ReaderMenuItem[] = [
		{
			label: "Contents and annotations",
			icon: ListTree,
			commandId: "reader.annotations",
			onSelect: props.onContents,
			disabled,
		},
		{
			label: "Search in book",
			icon: Search,
			commandId: "reader.search",
			onSelect: props.onSearch,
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
			label: props.bookmark.isOnScreen ? "Remove bookmark here" : "Bookmark here",
			icon: Bookmark,
			commandId: "reader.bookmark",
			onSelect: props.bookmark.toggle,
			disabled,
		}),
		...when(fold.isNarrow && IS_READ_ALOUD_SUPPORTED && !playback.rsvp, {
			label: listenLabel(playback),
			icon: Headphones,
			commandId: "listen.toggle",
			onSelect: () => void playback.voice.toggle(),
			disabled,
		}),
		...when(isMiniAvailable(), {
			label: quickRsvp.isAttached ? "Quick RSVP · on" : "Quick RSVP",
			icon: PictureInPicture,
			onSelect: quickRsvp.isAttached ? closeMini : quickRsvp.open,
			disabled,
		}),
		...when(!!fullscreen, {
			label: fullscreen?.isOn ? "Leave fullscreen" : "Fullscreen",
			icon: fullscreen?.isOn ? Minimize : Maximize,
			commandId: "reader.fullscreen",
			onSelect: () => fullscreen?.toggle(),
		}),
		...when(IS_READ_ALOUD_SUPPORTED, {
			label: "Listen settings",
			icon: Headphones,
			onSelect: () => void router.navigate({ href: "/tabs/settings/read-aloud" }),
		}),
		...when(!!sourceUrl, {
			label: `Open on ${series ? providerLabel(series.provider) : "website"}`,
			icon: ExternalLink,
			onSelect: () => sourceUrl && openLink(sourceUrl),
		}),
		{
			label: "Book details",
			icon: BookText,
			onSelect: () => void router.navigate({ href: `/tabs/library/book/${book.id}` }),
		},
		{ label: "Use the classic reader", icon: BookOpen, onSelect: () => setNewReaderOn(false) },
		...when(!!manageBook, {
			label: "Manage book…",
			icon: Settings2,
			separated: true,
			onSelect: () => manageBook?.(book),
		}),
	];
	return <ReaderMoreMenu title={book.title} items={items} />;
}
