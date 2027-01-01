import { readerKeyCommands } from "@/pages/reader/commands";
import type { ReaderViewHandle } from "@/pages/reader/view-types";
import { isFocusInPane } from "./reader-pane";
import type { ReaderCommandsInput } from "./use-reader-commands";

const NO_RSVP = { current: null };
/** RSVP, selection and the keys that page or scroll from anywhere; on the book's view its own keys do that. */
const KEY_COMMANDS = /^(rsvp\.|page\.|scroll\.|reader\.dismiss-selection$)/;

export function readerKeyCommandsFor({
	view,
	playback,
	appearance,
	...input
}: ReaderCommandsInput) {
	const handle: ReaderViewHandle = {
		jumpTo: () => {},
		goNext: () => view?.step(1),
		goPrev: () => view?.step(-1),
		goTowards: (side) => (view?.stepTowards ? view.stepTowards(side) : view?.step(side)),
		scrollBy: (px) => view?.step(px < 0 ? -1 : 1),
	};
	return readerKeyCommands({
		readerMode: playback.rsvp ? "rsvp" : "standard",
		paginationStyle: appearance.paginationStyle,
		isBlocked: input.isBlocked || !input.isReady,
		scrollViewRef: { current: handle },
		rsvpViewRef: playback.rsvp?.handle ?? NO_RSVP,
		handleRsvpToggle: playback.rsvp ? playback.exitRsvp : playback.enterRsvp,
		exitRsvpToStandard: playback.exitRsvp,
		hasSelection: input.isSelecting,
		cancelSelection: input.clearSelection,
	})
		.filter((command) => KEY_COMMANDS.test(command.id))
		.map((command) => {
			const isMove = /^(page|scroll)\./.test(command.id);
			if (!isMove && !command.id.startsWith("rsvp.")) return command;
			// Escape still leaves RSVP; every other key pressed in the side pane is the pane's.
			const isFree = () =>
				(command.id === "rsvp.exit" || !isFocusInPane()) && !(isMove && view?.hasFocus());
			return { ...command, when: () => isFree() && (command.when?.() ?? true) };
		});
}
