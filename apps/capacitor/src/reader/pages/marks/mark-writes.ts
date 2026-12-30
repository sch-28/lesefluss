import { log } from "@/utils/log";
import type { MarkNotices, Unsaved } from "./mark-notices";
import { MarkGone } from "./marks-io";

/** A failed write: what to call it, and how to make it again. */
export type Failure = { what: Unsaved; again: (() => void) | null };

/** Writes one after the other, so a change never overtakes the mark it changes. */
export function markWrites(on: {
	kept(): void;
	/** After the failed change was taken back. */
	failed(): void;
	/** The write is through, kept or not. */
	ended(): void;
	unsaved: MarkNotices["unsaved"];
}) {
	let started = 0;
	let running = 0;
	let last: Promise<unknown> = Promise.resolve();
	return {
		started: () => started,
		isRunning: () => running > 0,
		/** Answers whether it was kept. */
		write(run: () => Promise<unknown>, takeBack: () => void, failure: Failure) {
			started++;
			running++;
			const written = (running === 1 ? run() : last.then(run)).then(
				() => {
					on.kept();
					return true;
				},
				(err) => {
					log.warn("page-marks", `${failure.what} not saved:`, err);
					takeBack();
					if (!(err instanceof MarkGone)) on.unsaved(failure.what, failure.again);
					on.failed();
					return false;
				},
			);
			last = written.then(() => {
				running--;
				on.ended();
			});
			return written;
		},
	};
}
