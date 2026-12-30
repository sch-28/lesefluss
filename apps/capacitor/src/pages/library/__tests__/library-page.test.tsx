import { normalizeSeriesKey } from "@lesefluss/core";
import {
	createBrowserHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { flush, type Rendered, render } from "../../../test/render";

vi.mock("virtua", () => ({
	Virtualizer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	VList: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../components/book-cover", () => ({ default: () => null }));
vi.mock("../../../components/device-sync/device-badge", () => ({
	DeviceBadge: () => null,
	default: () => null,
}));
vi.mock("../../../contexts/ble-context", () => ({ useBLE: () => ({ isConnected: false }) }));
vi.mock("../../../contexts/book-sync-context", () => ({
	useBookSync: () => ({ activeBookId: null, isTransferring: false, clearError: () => {} }),
}));
vi.mock("../../../contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: false, isSyncing: false, syncNow: () => {} }),
}));
vi.mock("../../../services/social/collection-shares", () => ({
	useSharedCopyOwners: () => new Map(),
}));
vi.mock("../../../hooks/use-book-device-actions", () => ({ useBookDeviceActions: () => [] }));
vi.mock("../use-library-imports", () => ({
	useLibraryImports: () => ({ isImporting: false, pasteTextOpen: false, progress: null }),
}));

const books = [
	makeBook({ id: "b1", title: "Leviathan Wakes", seriesName: "The Expanse", seriesIndex: 1 }),
	makeBook({ id: "b2", title: "Caliban's War", seriesName: "The Expanse", seriesIndex: 2 }),
	makeBook({ id: "b3", title: "Watchmen" }),
	makeBook({ id: "b4", title: "Saga One" }),
];
const collections = [
	{
		id: "s1",
		name: "The Expanse",
		ordered: true,
		seriesKey: normalizeSeriesKey("The Expanse"),
		display: null,
		sortOrder: 1,
		bookCount: 2,
	},
	{
		id: "o1",
		name: "Reading order",
		ordered: true,
		seriesKey: null,
		display: null,
		sortOrder: 2,
		bookCount: 2,
	},
];
const membersOf: Record<string, { bookId: string; seriesIndex: number }[]> = {
	s1: [
		{ bookId: "b1", seriesIndex: 1 },
		{ bookId: "b2", seriesIndex: 2 },
	],
	o1: [
		{ bookId: "b4", seriesIndex: 1 },
		{ bookId: "b3", seriesIndex: 2 },
	],
};

const idle = {
	data: undefined,
	isPending: false,
	isSuccess: true,
	mutate: vi.fn(),
	mutateAsync: vi.fn(),
	reset: () => {},
};
const hooks: Record<string, (...args: never[]) => unknown> = {
	useBooks: () => ({ ...idle, data: { books, covers: new Map() } }),
	useCollections: () => ({ ...idle, data: collections }),
	useCollectionBookIds: (id: string | null) => ({
		...idle,
		data: id ? (membersOf[id] ?? []).map((m) => m.bookId) : [],
	}),
	useCollectionMembers: (id: string) => ({
		...idle,
		data: (membersOf[id] ?? []).map((m) => ({
			...m,
			collectionId: id,
			position: null,
			deleted: false,
			updatedAt: 0,
		})),
	}),
	useCollectionEntries: () => ({ ...idle, data: [] }),
	useCollectionMemberships: () => ({ ...idle, data: new Map() }),
	useMembershipDetails: () => ({ ...idle, data: new Map() }),
	useSeriesMemberships: () => ({ ...idle, data: new Map() }),
	useHighlightCounts: () => ({ ...idle, data: new Map() }),
	useSeries: () => ({ ...idle, data: [] }),
	useSmartShelves: () => ({ ...idle, data: [] }),
};
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: new Proxy(hooks, {
		get: (target, name: string) => target[name] ?? (() => idle),
	}),
}));

const { default: Library } = await import("..");
const { collectionImportRequest } = await import("../collection-import-request");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

function libraryRouter() {
	const root = createRootRoute({ component: () => <Outlet /> });
	const tabs = createRoute({
		getParentRoute: () => root,
		path: "/tabs",
		component: () => <Outlet />,
	});
	const library = createRoute({
		getParentRoute: () => tabs,
		path: "/library",
		component: () => <Outlet />,
	});
	const index = createRoute({
		getParentRoute: () => library,
		path: "/",
		validateSearch: (s: Record<string, unknown>) => ({
			collection: s.collection as string | undefined,
			shelf: s.shelf as string | undefined,
		}),
		component: Library,
	});
	const storage = createRoute({
		getParentRoute: () => library,
		path: "/storage",
		validateSearch: (s: Record<string, unknown>) => ({ into: s.into as string | undefined }),
		component: () => <p>storage browser</p>,
	});
	return createRouter({
		routeTree: root.addChildren([tabs.addChildren([library.addChildren([index, storage])])]),
		history: createBrowserHistory(),
	});
}

async function openLibrary(collection?: string) {
	window.history.replaceState(
		null,
		"",
		collection ? `/tabs/library/?collection=${collection}` : "/tabs/library/",
	);
	const router = libraryRouter();
	view = await render(<RouterProvider router={router} />);
	await flush();
	return router;
}

const shownBookIds = () =>
	[...(view?.container.querySelectorAll("[data-book-id]") ?? [])].map((card) =>
		card.getAttribute("data-book-id"),
	);

describe("Library page", () => {
	it.each([
		["an ordered collection", "o1", ["b4", "b3"]],
		["a series", "s1", ["b1", "b2"]],
	])("shows each book of %s once", async (_kind, id, bookIds) => {
		await openLibrary(id);
		expect(shownBookIds()).toEqual(bookIds);
	});

	it("shows every book of the whole library once", async () => {
		await openLibrary();
		expect(shownBookIds().sort()).toEqual(["b1", "b2", "b3", "b4"]);
	});

	it("an import passed on from a collection opens the sheet, and From your storage keeps the collection (LESE-426)", async () => {
		collectionImportRequest.raise();
		const router = await openLibrary("o1");
		const storage = [...document.body.querySelectorAll("button, [role=menuitem]")].find((el) =>
			el.textContent?.includes("From your storage"),
		) as HTMLElement | undefined;
		expect(storage).toBeDefined();
		await act(async () => storage?.click());
		await flush();
		expect(router.state.location.pathname).toBe("/tabs/library/storage");
		expect(router.state.location.search).toEqual({ into: "o1" });
	});
});
