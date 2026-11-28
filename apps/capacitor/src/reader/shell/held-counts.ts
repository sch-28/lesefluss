import { flushPositionCounts, setPositionLayout } from "../../services/telemetry/position-counts";
import { onSuspend } from "./on-suspend";

/** The position counts while `session` is held: its layout, and sent on a suspend and by the returned stop. */
export function holdPositionCounts(session: object): () => void {
	setPositionLayout("renderer" in session ? "scroll" : "page-book");
	const stopSuspend = onSuspend(flushPositionCounts);
	return () => {
		stopSuspend();
		flushPositionCounts();
	};
}
