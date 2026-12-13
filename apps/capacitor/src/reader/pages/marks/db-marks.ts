import {
	addPageMark,
	getPageMarksByBook,
	setPageMarkDeleted,
	updatePageMark,
} from "@/services/db/queries/page-marks";
import { scheduleSyncPush } from "@/services/sync";
import type { MarksIO } from "./marks-store";

const pushed =
	<A extends unknown[]>(write: (...args: A) => Promise<void>) =>
	async (...args: A) => {
		await write(...args);
		scheduleSyncPush();
	};

/** The marks as this device keeps them; every kept change goes out with the next push. */
export const DB_MARKS: MarksIO = {
	load: getPageMarksByBook,
	add: pushed(addPageMark),
	update: pushed(updatePageMark),
	setDeleted: pushed(setPageMarkDeleted),
};
