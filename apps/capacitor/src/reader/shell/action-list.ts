import {
	AudioWaveform,
	Bookmark,
	Headphones,
	ListTree,
	type LucideIcon,
	MessageSquarePlus,
	Pen,
	Search,
	Zap,
} from "lucide-react";
import type { HeaderFold } from "@/pages/reader/header-width";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";

/** One reader action, as an icon in the header or as a row of ⋯. */
export type ReaderAction = {
	id: ActionId;
	label: string;
	/** What a press does now, for the tooltip and the ⋯ row, where `label` only names the control. */
	hint?: string;
	/** Null for Aa, whose glyph is text. */
	icon: LucideIcon | null;
	commandId?: string;
	onSelect: () => void;
	disabled: boolean;
	isActive?: boolean;
	/** A toggle says whether it is on. */
	isPressed?: boolean;
	/** Not offered now, but its place is kept so the icons beside it stay. */
	isHeld?: boolean;
	/** Stays in the header at any width. */
	isPinned?: boolean;
	testId?: string;
};

const FACES = {
	appearance: { label: "Appearance", icon: null, commandId: "reader.appearance" },
	rsvp: { label: "Switch to RSVP reader", icon: Zap, commandId: "reader.rsvp-toggle" },
	draw: { label: "Draw on pages", icon: Pen, testId: "draw-start" },
	comment: { label: "Comment on a spot", icon: MessageSquarePlus, testId: "page-comment-button" },
	contents: {
		label: "Contents and annotations",
		icon: ListTree,
		commandId: "reader.annotations",
	},
	bookmark: { label: "Bookmark", icon: Bookmark, commandId: "reader.bookmark" },
	listen: { label: "Listen", icon: Headphones },
	search: { label: "Search in book", icon: Search, commandId: "reader.search" },
	ambience: { label: "Ambient sound", icon: AudioWaveform, commandId: "reader.ambience-mixer" },
} satisfies Record<string, Pick<ReaderAction, "label" | "icon" | "commandId" | "testId">>;

export type ActionId = keyof typeof FACES;
type ActionState = Partial<ReaderAction> & Pick<ReaderAction, "onSelect" | "disabled">;

const TEXT_ORDER: ActionId[] = [
	"appearance",
	"rsvp",
	"contents",
	"bookmark",
	"listen",
	"search",
	"ambience",
];
const PAGES_ORDER: ActionId[] = [
	"appearance",
	"draw",
	"comment",
	"contents",
	"bookmark",
	"search",
	"ambience",
];

const noop = () => {};

/** The actions of a book shown as words or as pages, the most important first; an action without a state is not this book's. */
export function actionList(
	isPages: boolean,
	states: Partial<Record<ActionId, ActionState | null>>,
): ReaderAction[] {
	return (isPages ? PAGES_ORDER : TEXT_ORDER).flatMap((id) => {
		const state = states[id];
		return state ? [{ id, ...FACES[id], ...state }] : [];
	});
}

/** The same list before the book is open: every action it will have, disabled. */
export function loadingActions(book: {
	isPages: boolean;
	hasComment: boolean;
	hasSearch: boolean;
	isAmbienceOn: boolean;
}) {
	const held: ActionState = { onSelect: noop, disabled: true };
	return actionList(book.isPages, {
		appearance: held,
		rsvp: held,
		draw: held,
		comment: book.hasComment ? held : null,
		contents: held,
		bookmark: held,
		listen: IS_READ_ALOUD_SUPPORTED ? held : null,
		search: book.hasSearch ? held : null,
		ambience: { ...held, isPinned: book.isAmbienceOn },
	});
}

/** The actions the header keeps longest: Aa and RSVP or Draw, and a buddy read's Comment. */
export function essentialCount(actions: readonly ReaderAction[]): number {
	return actions.some(({ id }) => id === "comment") ? 3 : 2;
}

/** The header's icons from left to right, and the rows ⋯ takes. The first action sits beside ⋯,
 *  so a wider row adds icons on the left and moves none. */
export function splitActions(actions: readonly ReaderAction[], { shown }: HeaderFold) {
	const folding = actions.filter(({ isPinned }) => !isPinned);
	const pinned = actions.filter(({ isPinned }) => isPinned);
	return {
		inHeader: [...folding.slice(0, shown), ...pinned].reverse(),
		inMenu: folding.slice(shown).filter(({ isHeld }) => !isHeld),
	};
}
