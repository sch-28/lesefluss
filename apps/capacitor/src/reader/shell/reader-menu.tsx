import { useRouter } from "@tanstack/react-router";
import {
	AudioWaveform,
	BookText,
	ExternalLink,
	Headphones,
	ListTree,
	Maximize,
	Minimize,
	Search,
	Settings2,
} from "lucide-react";
import { useContext } from "react";
import { ManageBookContext } from "@/contexts/manage-book-context";
import { type ReaderMenuItem, ReaderMoreMenu } from "@/pages/reader/more-menu";
import { externalSourceUrl } from "@/services/catalog/client";
import { queryHooks } from "@/services/db/hooks";
import { providerLabel } from "@/services/serial-scrapers";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import { bookTitle } from "@/utils/entry-title";
import { openLink } from "@/utils/open-link";
import { AmbienceContext } from "./ambience-context";
import type { HeaderProps } from "./reader-header";
import { wordMenuItems } from "./word-actions";

const when = (condition: boolean, item: ReaderMenuItem) => (condition ? [item] : []);

export function ReaderMenu(props: HeaderProps) {
	const { book, words, fold, fullscreen } = props;
	const disabled = !props.isReady;
	const router = useRouter();
	const manageBook = useContext(ManageBookContext);
	const ambience = useContext(AmbienceContext);
	const { data: series } = queryHooks.useSeries(book.seriesId);
	const sourceUrl =
		book.chapterSourceUrl ??
		book.sourceUrl ??
		(book.catalogId ? externalSourceUrl(book.catalogId) : null);
	const items: ReaderMenuItem[] = [
		...when(!!props.onContents, {
			label: "Contents and annotations",
			icon: ListTree,
			commandId: "reader.annotations",
			onSelect: () => props.onContents?.(),
			disabled,
		}),
		...(words ? wordMenuItems(words, fold, disabled) : []),
		...when(!words && !!props.onSearch, {
			label: "Search in book",
			icon: Search,
			commandId: "reader.search",
			onSelect: () => props.onSearch?.(),
			disabled,
		}),
		...when(!!fullscreen, {
			label: fullscreen?.isOn ? "Leave fullscreen" : "Fullscreen",
			icon: fullscreen?.isOn ? Minimize : Maximize,
			commandId: "reader.fullscreen",
			onSelect: () => fullscreen?.toggle(),
		}),
		...when(IS_READ_ALOUD_SUPPORTED && !!words, {
			label: "Listen settings",
			icon: Headphones,
			onSelect: () => void router.navigate({ href: "/tabs/settings/read-aloud" }),
		}),
		...when(!!ambience, {
			label: "Ambient sound",
			icon: AudioWaveform,
			commandId: "reader.ambience-mixer",
			onSelect: () => ambience?.openMixer(),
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
		...when(!!manageBook, {
			label: "Manage book…",
			icon: Settings2,
			separated: true,
			onSelect: () => manageBook?.(book),
		}),
	];
	return <ReaderMoreMenu title={bookTitle(book)} items={items} />;
}
