import { SERVER_SYNC_CAPABILITIES, type SyncResponse } from "@lesefluss/core";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../../db/__tests__/test-db";

const testDb = createTestDb();
vi.mock("../../db/index", () => ({
	get db() {
		return testDb.db;
	},
}));
vi.mock("@capacitor/preferences", () => {
	const store = new Map<string, string>();
	return {
		Preferences: {
			get: async ({ key }: { key: string }) => ({ value: store.get(key) ?? null }),
			set: async ({ key, value }: { key: string; value: string }) => {
				store.set(key, value);
			},
			remove: async ({ key }: { key: string }) => {
				store.delete(key);
			},
		},
	};
});
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));

const { applySnapshot } = await import("../apply-snapshot");
const { queries } = await import("../../db/queries");
const { getBookContent } = await import("../../db/queries/books");

afterAll(() => testDb.close());

describe("a page book pulled to a device that lacks it", () => {
	it("is added with its cover, page progress and finished state", async () => {
		const snapshot = {
			books: [
				{
					bookId: "c0ffee00",
					title: "Saga",
					author: null,
					fileSize: 0,
					wordCount: 200_000,
					wordPosition: 199_400,
					finishedAt: 5_000,
					content: "",
					coverImage: "data:image/png;base64,iVBORw0KGgo=",
					chapterStatus: "fetched",
					deleted: false,
					positionUnit: "page",
					originalFormat: "cbz",
					sourceSha256: "a".repeat(64),
					updatedAt: 5_000,
					metadataUpdatedAt: 5_000,
				},
			],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			serverCapabilities: [...SERVER_SYNC_CAPABILITIES],
			contentBookIds: [],
		} as unknown as SyncResponse;

		await applySnapshot(snapshot, [], { source: "sync", isFirstPull: true });

		const [book] = await queries.getBooksForSync();
		expect(book).toMatchObject({
			id: "c0ffee00",
			positionUnit: "page",
			wordCount: 200_000,
			wordPosition: 199_400,
			finishedAt: 5_000,
		});
		expect((await getBookContent("c0ffee00"))?.coverImage).toBeTruthy();
	});
});
