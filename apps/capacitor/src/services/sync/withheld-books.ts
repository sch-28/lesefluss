import { Preferences } from "@capacitor/preferences";

const COUNT_KEY = "sync_withheld_book_count";
const DISMISSED_KEY = "sync_withheld_notice_dismissed";

export type WithheldBooks = {
	/** How many books the last pull left out because this build cannot read them. */
	count: number;
	/** The count the reader dismissed the hint at; a larger one is news again. */
	dismissedAt: number;
};

async function readCount(key: string): Promise<number> {
	const { value } = await Preferences.get({ key });
	const count = Number(value);
	return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

export async function getWithheldBooks(): Promise<WithheldBooks> {
	const [count, dismissedAt] = await Promise.all([readCount(COUNT_KEY), readCount(DISMISSED_KEY)]);
	return { count, dismissedAt };
}

/**
 * A server that does not report the count withholds nothing this build knows
 * of. Once nothing is withheld, the dismissal goes too.
 */
export async function setWithheldBookCount(count: number | undefined): Promise<void> {
	if (count !== undefined && Number.isSafeInteger(count) && count > 0) {
		await Preferences.set({ key: COUNT_KEY, value: String(count) });
	} else {
		await clearWithheldBooks();
	}
}

export async function dismissWithheldNotice(count: number): Promise<void> {
	await Preferences.set({ key: DISMISSED_KEY, value: String(count) });
}

export async function clearWithheldBooks(): Promise<void> {
	await Promise.all([
		Preferences.remove({ key: COUNT_KEY }),
		Preferences.remove({ key: DISMISSED_KEY }),
	]);
}
