import { beforeEach, describe, expect, it, vi } from "vitest";

const preferenceStore = new Map<string, string>();

vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: vi.fn(async ({ key }: { key: string }) => ({ value: preferenceStore.get(key) ?? null })),
		set: vi.fn(async ({ key, value }: { key: string; value: string }) => {
			preferenceStore.set(key, value);
		}),
		remove: vi.fn(async ({ key }: { key: string }) => {
			preferenceStore.delete(key);
		}),
	},
}));

const {
	clearWithheldBooks,
	dismissWithheldNotice,
	getWithheldBooks,
	hasUndismissedWithheld,
	setWithheldBooks,
} = await import("../withheld-books");

const none = { count: 0, ids: [], dismissedAt: 0, dismissedIds: [] };

describe("withheld books", () => {
	beforeEach(() => preferenceStore.clear());

	it("keeps the count and the ids the last pull reported", async () => {
		await setWithheldBooks(3, ["a", "b", "c"]);
		expect(await getWithheldBooks()).toEqual({ ...none, count: 3, ids: ["a", "b", "c"] });
		await setWithheldBooks(1, ["b"]);
		expect(await getWithheldBooks()).toMatchObject({ count: 1, ids: ["b"] });
	});

	it("reads nothing when the server withholds nothing or does not say", async () => {
		expect(await getWithheldBooks()).toEqual(none);
		await setWithheldBooks(2, ["a", "b"]);
		await setWithheldBooks(0, []);
		expect(await getWithheldBooks()).toEqual(none);
		await setWithheldBooks(2, ["a", "b"]);
		await setWithheldBooks(undefined, undefined);
		expect(await getWithheldBooks()).toEqual(none);
	});

	it("shows the hint again for a different withheld book, even at an equal or lower count", async () => {
		await setWithheldBooks(2, ["a", "b"]);
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(true);
		await dismissWithheldNotice(await getWithheldBooks());
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(false);
		await setWithheldBooks(1, ["a"]);
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(false);
		await setWithheldBooks(1, ["c"]);
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(true);
	});

	it("falls back to the count with a server that sends no ids", async () => {
		await setWithheldBooks(2, undefined);
		await dismissWithheldNotice(await getWithheldBooks());
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(false);
		await setWithheldBooks(3, undefined);
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(true);
	});

	it("drops a dismissal once nothing is withheld", async () => {
		await setWithheldBooks(2, ["a", "b"]);
		await dismissWithheldNotice(await getWithheldBooks());
		await setWithheldBooks(0, []);
		await setWithheldBooks(1, ["a"]);
		expect(hasUndismissedWithheld(await getWithheldBooks())).toBe(true);
	});

	it("forgets the books and the dismissal with the account", async () => {
		await setWithheldBooks(4, ["a"]);
		await dismissWithheldNotice(await getWithheldBooks());
		await clearWithheldBooks();
		expect(await getWithheldBooks()).toEqual(none);
	});
});
