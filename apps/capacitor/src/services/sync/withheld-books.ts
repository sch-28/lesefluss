import { Preferences } from "@capacitor/preferences";

const COUNT_KEY = "sync_withheld_book_count";
const IDS_KEY = "sync_withheld_book_ids";
const DISMISSED_KEY = "sync_withheld_notice_dismissed";
const DISMISSED_IDS_KEY = "sync_withheld_notice_dismissed_ids";

export type WithheldBooks = {
	/** How many books the last pull left out because this build cannot read them. */
	count: number;
	/** Their ids; empty from a server that sends only the count. */
	ids: string[];
	/** The count the reader dismissed the hint at. */
	dismissedAt: number;
	/** The ids the reader dismissed the hint for. */
	dismissedIds: string[];
};

async function readCount(key: string): Promise<number> {
	const { value } = await Preferences.get({ key });
	const count = Number(value);
	return Number.isSafeInteger(count) && count > 0 ? count : 0;
}

async function readIds(key: string): Promise<string[]> {
	const { value } = await Preferences.get({ key });
	try {
		const ids = JSON.parse(value ?? "[]") as unknown;
		return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
	} catch {
		return [];
	}
}

export async function getWithheldBooks(): Promise<WithheldBooks> {
	const [count, ids, dismissedAt, dismissedIds] = await Promise.all([
		readCount(COUNT_KEY),
		readIds(IDS_KEY),
		readCount(DISMISSED_KEY),
		readIds(DISMISSED_IDS_KEY),
	]);
	return { count, ids, dismissedAt, dismissedIds };
}

/** Whether a withheld book is one the reader has not dismissed the hint for. */
export function hasUndismissedWithheld(w: WithheldBooks): boolean {
	if (w.count === 0) return false;
	if (w.ids.length === 0) return w.count > w.dismissedAt;
	const dismissed = new Set(w.dismissedIds);
	return w.ids.some((id) => !dismissed.has(id));
}

/**
 * A server that does not report the count withholds nothing this build knows
 * of. Once nothing is withheld, the dismissal goes too.
 */
export async function setWithheldBooks(
	count: number | undefined,
	ids: string[] | undefined,
): Promise<void> {
	if (count !== undefined && Number.isSafeInteger(count) && count > 0) {
		await Promise.all([
			Preferences.set({ key: COUNT_KEY, value: String(count) }),
			Preferences.set({ key: IDS_KEY, value: JSON.stringify(ids ?? []) }),
		]);
	} else {
		await clearWithheldBooks();
	}
}

export async function dismissWithheldNotice(
	w: Pick<WithheldBooks, "count" | "ids">,
): Promise<void> {
	await Promise.all([
		Preferences.set({ key: DISMISSED_KEY, value: String(w.count) }),
		Preferences.set({ key: DISMISSED_IDS_KEY, value: JSON.stringify(w.ids) }),
	]);
}

export async function clearWithheldBooks(): Promise<void> {
	await Promise.all(
		[COUNT_KEY, IDS_KEY, DISMISSED_KEY, DISMISSED_IDS_KEY].map((key) =>
			Preferences.remove({ key }),
		),
	);
}
