import type { SpreadPlan } from "../../pages/layout/spread-plan";
import type { PagesViewOptions, ShownPage } from "./page-positions";

/**
 * The page after a page view's last page: a turn on from the last page opens it
 * while the offer stands, a turn back closes it without turning, and any page
 * shown closes it. It holds no position, so nothing saves on it.
 */
export function pastEndPage(
	{ onShow, pastEnd }: Pick<PagesViewOptions, "onShow" | "pastEnd">,
	pageCount: number,
) {
	let isOn = false;
	const set = (on: boolean) => {
		if (on === isOn || (on && !pastEnd?.isOffered())) return;
		isOn = on;
		pastEnd?.onChange(on);
	};
	return {
		show(shown: ShownPage) {
			set(false);
			onShow(shown);
		},
		close: () => set(false),
		/** Whether the turn from `current` to `index`, clamped to `to`, stays on this page or the last one. */
		takesTurn(index: number, to: number, current: number): boolean {
			if (isOn && index < pageCount) set(false);
			if (to !== current) return false;
			if (index > current) set(true);
			return true;
		},
		/** The view's `step`, and whether a turn on from its last page opens this one. */
		nav(at: () => { current: number; spreads: SpreadPlan | null }, turnTo: (to: number) => void) {
			const step = (by: 1 | -1): void => {
				const { current, spreads } = at();
				const to = spreads ? spreads.step(current, by) : current + by;
				if (isOn) {
					if (by < 0) set(false);
				} else if (by > 0 && to <= current) set(true);
				else turnTo(to);
			};
			return { step, isPastEndOffered: () => pastEnd?.isOffered() ?? false };
		},
	};
}
