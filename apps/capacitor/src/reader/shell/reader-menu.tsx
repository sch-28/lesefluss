import { useRouter } from "@tanstack/react-router";
import {
	BookText,
	ChevronLeft,
	ChevronRight,
	ExternalLink,
	Maximize,
	Minimize,
	Settings2,
} from "lucide-react";
import { useContext } from "react";
import { ManageBookContext } from "@/contexts/manage-book-context";
import type { ChapterNav } from "@/pages/reader/chapter-buttons";
import { type ReaderMenuItem, ReaderMoreMenu } from "@/pages/reader/more-menu";
import { externalSourceUrl } from "@/services/catalog/client";
import { queryHooks } from "@/services/db/hooks";
import { providerLabel } from "@/services/serial-scrapers";
import { bookTitle } from "@/utils/entry-title";
import { openLink } from "@/utils/open-link";
import type { ReaderAction } from "./action-list";
import { autoScrollItems } from "./auto-scroll-controls";
import type { HeaderProps } from "./reader-header";
import { quickRsvpItems } from "./word-actions";

const when = (condition: boolean, item: ReaderMenuItem) => (condition ? [item] : []);

/** One list of the groups that have items, each after the first under a rule. */
const grouped = (groups: ReaderMenuItem[][]) =>
	groups
		.filter((group) => group.length > 0)
		.flatMap(([first, ...rest], i) => [{ ...first, separated: i > 0 }, ...rest]);

type Props = Pick<HeaderProps, "book" | "isReady" | "words" | "fullscreen"> & {
	/** What the header has no room for, in list order. */
	actions: readonly ReaderAction[];
	/** The header holds the way out of fullscreen, so ⋯ does not. */
	hasLeaveIcon: boolean;
	/** A serial's chapters, where the header has no room for their arrows. */
	chapterNav: ChapterNav | null;
};

const menuItemOf = ({ icon, ...action }: ReaderAction): ReaderMenuItem => ({
	label: action.hint ?? action.label,
	icon: icon ?? undefined,
	commandId: action.commandId,
	onSelect: action.onSelect,
	disabled: action.disabled,
});

const chapterItems = ({ hasPrev, hasNext, onPrev, onNext }: ChapterNav): ReaderMenuItem[] => [
	{ label: "Previous chapter", icon: ChevronLeft, onSelect: onPrev, disabled: !hasPrev },
	{ label: "Next chapter", icon: ChevronRight, onSelect: onNext, disabled: !hasNext },
];

export function ReaderMenu({
	book,
	isReady,
	words,
	fullscreen,
	actions,
	hasLeaveIcon,
	chapterNav,
}: Props) {
	const router = useRouter();
	const manageBook = useContext(ManageBookContext);
	const { data: series } = queryHooks.useSeries(book.seriesId);
	const sourceUrl =
		book.chapterSourceUrl ??
		book.sourceUrl ??
		(book.catalogId ? externalSourceUrl(book.catalogId) : null);
	const header = [...actions.map(menuItemOf), ...(chapterNav ? chapterItems(chapterNav) : [])];
	const reading = [
		...(words ? autoScrollItems(words.playback.autoScroll, !isReady) : []),
		...when(!!fullscreen && !hasLeaveIcon, {
			label: fullscreen?.isOn ? "Leave fullscreen" : "Fullscreen",
			icon: fullscreen?.isOn ? Minimize : Maximize,
			commandId: "reader.fullscreen",
			onSelect: () => fullscreen?.toggle(),
		}),
		...(words ? quickRsvpItems(words.quickRsvp, !isReady) : []),
	];
	const about = [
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
	];
	const manage = when(!!manageBook, {
		label: "Manage book…",
		icon: Settings2,
		onSelect: () => manageBook?.(book),
	});
	return (
		<ReaderMoreMenu title={bookTitle(book)} items={grouped([header, reading, about, manage])} />
	);
}
