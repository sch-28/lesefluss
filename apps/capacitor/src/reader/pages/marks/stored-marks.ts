import type { PageMarkRow } from "@/services/db/schema";
import { log } from "@/utils/log";
import type { MarksIO } from "./marks-io";

/**
 * Reads a book's stored marks at first, and again after `outdate`, once nothing is under way: rows
 * read while the reader drew are read anew, so a change made meanwhile is never undone by them.
 */
export function storedMarks(
	bookId: string,
	io: MarksIO,
	on: {
		isBusy(): boolean;
		/** Counts the reader's own changes. */
		edits(): number;
		first(rows: readonly PageMarkRow[]): void;
		again(rows: readonly PageMarkRow[]): void;
		failed(): void;
	},
) {
	let state: "loading" | "ready" | "failed" = "loading";
	let isStale = false;
	let isReading = false;

	const settle = () => {
		if (!isStale || isReading || state !== "ready" || on.isBusy()) return;
		isStale = false;
		isReading = true;
		const at = on.edits();
		io.load(bookId).then(
			(rows) => {
				isReading = false;
				if (on.edits() !== at || on.isBusy()) isStale = true;
				else on.again(rows);
				settle();
			},
			(err) => {
				isReading = false;
				isStale = true;
				log.warn("page-marks", "marks not read again:", err);
			},
		);
	};

	const load = async (): Promise<boolean> => {
		state = "loading";
		const at = on.edits();
		try {
			const rows = await io.load(bookId);
			state = "ready";
			on.first(rows);
			if (on.edits() !== at) isStale = true;
			settle();
			return true;
		} catch (err) {
			state = "failed";
			log.warn("page-marks", "marks not read:", err);
			on.failed();
			return false;
		}
	};

	return {
		load,
		hasFailed: () => state === "failed",
		outdate() {
			isStale = true;
			settle();
		},
		/** Later in this tick: a gesture ends before it hands over what it drew. */
		settleSoon() {
			if (isStale) queueMicrotask(settle);
		},
	};
}
