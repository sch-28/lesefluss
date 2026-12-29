import {
	addPageMarks,
	getPageMarksByBook,
	setPageMarksDeleted,
	updatePageMark,
} from "@/services/db/queries/page-marks";
import { marksChanged, onMarksChanged } from "@/services/page-marks/marks-changed";
import { scheduleSyncPush } from "@/services/sync";
import { MarkGone, type MarksIO } from "./marks-io";

const pushed =
	<A extends unknown[]>(write: (...args: A) => Promise<void>) =>
	async (...args: A) => {
		await write(...args);
		scheduleSyncPush();
	};

/** The marks as this device keeps them; every kept change goes out with the next push. */
export const DB_MARKS: MarksIO = {
	load: getPageMarksByBook,
	add: pushed(addPageMarks),
	update: pushed(async (row) => {
		if (!(await updatePageMark(row))) throw new MarkGone(row.id);
	}),
	setDeleted: pushed(setPageMarksDeleted),
	watch: onMarksChanged,
	tell: marksChanged,
};
