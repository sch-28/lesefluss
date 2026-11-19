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

const { clearWithheldBooks, dismissWithheldNotice, getWithheldBooks, setWithheldBookCount } =
	await import("../withheld-books");

describe("withheld books", () => {
	beforeEach(() => preferenceStore.clear());

	it("keeps the count the last pull reported", async () => {
		await setWithheldBookCount(3);
		expect(await getWithheldBooks()).toEqual({ count: 3, dismissedAt: 0 });
		await setWithheldBookCount(1);
		expect((await getWithheldBooks()).count).toBe(1);
	});

	it("reads zero when the server withholds nothing or does not say", async () => {
		expect((await getWithheldBooks()).count).toBe(0);
		await setWithheldBookCount(2);
		await setWithheldBookCount(0);
		expect((await getWithheldBooks()).count).toBe(0);
		await setWithheldBookCount(2);
		await setWithheldBookCount(undefined);
		expect((await getWithheldBooks()).count).toBe(0);
	});

	it("keeps a dismissal while books stay withheld and drops it once none are", async () => {
		await setWithheldBookCount(2);
		await dismissWithheldNotice(2);
		await setWithheldBookCount(3);
		expect(await getWithheldBooks()).toEqual({ count: 3, dismissedAt: 2 });
		await setWithheldBookCount(0);
		await setWithheldBookCount(1);
		expect(await getWithheldBooks()).toEqual({ count: 1, dismissedAt: 0 });
	});

	it("forgets the count and the dismissal with the account", async () => {
		await setWithheldBookCount(4);
		await dismissWithheldNotice(4);
		await clearWithheldBooks();
		expect(await getWithheldBooks()).toEqual({ count: 0, dismissedAt: 0 });
	});
});
