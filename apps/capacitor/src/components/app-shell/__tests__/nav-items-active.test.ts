import { describe, expect, it, vi } from "vitest";

vi.mock("../../../contexts/sync-context", () => ({ useSyncContext: () => ({}) }));
vi.mock("../../../services/social/cache", () => ({ useRefetchSocialOnForeground: () => {} }));
vi.mock("../../../services/social/inbox", () => ({ useUnreadCount: () => ({}) }));
vi.mock("../../../services/sync", () => ({ SYNC_ENABLED: true }));

const { activeCollectionId, isSidebarListPage } = await import("../nav-items");

describe("isSidebarListPage", () => {
	it("hands the highlight to the sidebar row on a collection, shelf or series page", () => {
		expect(isSidebarListPage("/tabs/library", { collection: "c1" })).toBe(true);
		expect(isSidebarListPage("/tabs/library", { shelf: "s1" })).toBe(true);
		expect(isSidebarListPage("/tabs/library/series/wn", {})).toBe(true);
		expect(isSidebarListPage("/tabs/library/all-series", {})).toBe(true);
		expect(isSidebarListPage("/tabs/library/collections/c1", {})).toBe(true);
		expect(isSidebarListPage("/tabs/library/collections/c1/edit", {})).toBe(true);
	});

	it("keeps it on Library for the library itself and its other pages", () => {
		expect(isSidebarListPage("/tabs/library", {})).toBe(false);
		expect(isSidebarListPage("/tabs/library/book/b1", {})).toBe(false);
		expect(isSidebarListPage("/tabs/stats", {})).toBe(false);
		expect(isSidebarListPage("/tabs/library/collections/new", {})).toBe(false);
	});
});

describe("activeCollectionId", () => {
	it("decodes the collection page's id, and keeps a malformed escape as typed rather than throwing (LESE-339)", () => {
		expect(activeCollectionId("/tabs/library/collections/a%20b", {})).toBe("a b");
		expect(activeCollectionId("/tabs/library/collections/50%", {})).toBe("50%");
		expect(isSidebarListPage("/tabs/library/collections/%E0%A4%A", {})).toBe(true);
	});
});
