import type { ComponentProps } from "react";
import { ScrubBar } from "./scrub-bar";
import { WithTextStatus } from "./status-line/status-slot";
import { useBarShown } from "./use-bar-shown";
import type { LayoutView } from "./use-layout-view";

type Props = Omit<ComponentProps<typeof ScrubBar>, "isResting" | "onShow"> & {
	view: Pick<LayoutView, "onBarCue" | "pagesIn"> | null;
	/** False where the bar lies in the flow (RSVP, several columns, search hits): a resting bar there would reflow the text. */
	canRest: boolean;
	isHeldOpen?: boolean;
	/** Off in RSVP; on in several columns too, where the bar cannot rest. */
	showsStatus: boolean;
};

export function ReaderNav({ view, canRest, isHeldOpen = false, showsStatus, ...bar }: Props) {
	const [isShown, setShown] = useBarShown(view);
	const isResting = canRest && !isShown && !isHeldOpen;
	const nav = <ScrubBar {...bar} isResting={isResting} onShow={() => setShown(true)} />;
	return <WithTextStatus {...bar} view={view} isShown={showsStatus} nav={nav} />;
}
