import { toast } from "@/components/toast";
import type { MarkNoun } from "./mark-words";

/** What a change came to: kept, or refused because the page or the book is full. */
export type MarkResult = "done" | "page-full" | "book-full";
export type Refusal = Exclude<MarkResult, "done">;

/** The change that was not written: a mark, a page's marks from the Drawings list, or an undo or redo. */
export type Unsaved = MarkNoun | "deletion" | "page-deletion" | "page-undo" | "step";

/** What a book's marks tell the reader. */
export type MarkNotices = {
	refused(result: Refusal): void;
	/** A change was not written and is taken back; `again` makes it once more, null for an undo or redo. */
	unsaved(what: Unsaved, again: (() => void) | null): void;
	/** The mark a change was meant for was deleted elsewhere; `addBack` keeps the changed one as a new one. */
	gone(what: MarkNoun, addBack: () => void): void;
	/** The book's marks could not be read; `again` reads them once more. */
	unread(again: () => void): void;
	/** They were read after all, or the book was left. */
	unreadOver(): void;
};

export const SILENT: MarkNotices = {
	refused() {},
	unsaved() {},
	gone() {},
	unread() {},
	unreadOver() {},
};

export const STEP_TOAST = "draw-step-page";
const REFUSALS: Record<Refusal, string> = {
	"page-full": "This page holds as many drawings as it can. Erase some to add more.",
	"book-full": "This book holds as many drawings as it can. Erase some to add more.",
};
const UNSAVED = {
	drawing: "Couldn't save your drawing.",
	note: "Couldn't save your note.",
	deletion: "Couldn't delete it.",
	"page-deletion": "Couldn't delete the page's drawings.",
	"page-undo": "Couldn't bring the drawings back.",
	step: "Couldn't undo or redo that.",
} satisfies Record<Unsaved, string>;
/** Time to read it and reach Try again; a note's words are gone after it. */
const UNSAVED_MS = 15_000;
const UNREAD_MS = 20_000;

/** Notices as toasts. Changes that fail while one still shows are made again together. */
export function toastNotices(): MarkNotices {
	let waiting: (() => void)[] = [];
	let failures = 0;
	let shownAt = 0;
	// A tapped toast is dismissed frames later, with whatever then holds its id: the next one gets its own.
	const rounds = { unsaved: 0, unread: 0 };
	let isUnread = false;
	const idOf = (what: keyof typeof rounds) => `page-marks-${what}-${rounds[what]}`;
	return {
		refused: (result) => toast.warning(REFUSALS[result], { id: "page-marks-full" }),
		unsaved(what, again) {
			if (what === "step") toast.dismiss(STEP_TOAST);
			const now = Date.now();
			if (now - shownAt > UNSAVED_MS) {
				waiting = [];
				failures = 0;
			}
			shownAt = now;
			failures++;
			if (again) waiting.push(again);
			toast.error(failures > 1 ? "Couldn't save your last changes." : UNSAVED[what], {
				id: idOf("unsaved"),
				duration: UNSAVED_MS,
				...(waiting.length > 0 && {
					action: {
						label: "Try again",
						onClick() {
							rounds.unsaved++;
							const all = waiting;
							waiting = [];
							failures = 0;
							for (const make of all) make();
						},
					},
				}),
			});
		},
		gone(what, addBack) {
			toast.dismiss(STEP_TOAST);
			toast.warning(`This ${what} was deleted on another device.`, {
				duration: UNSAVED_MS,
				action: { label: "Add it back", onClick: addBack },
			});
		},
		unread(again) {
			isUnread = true;
			toast.error("Couldn't load this book's drawings.", {
				id: idOf("unread"),
				duration: UNREAD_MS,
				action: {
					label: "Try again",
					onClick() {
						rounds.unread++;
						again();
					},
				},
			});
		},
		unreadOver() {
			if (isUnread) toast.dismiss(idOf("unread"));
			isUnread = false;
		},
	};
}
