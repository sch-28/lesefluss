import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../../test/render";

vi.mock("../../../hooks/use-media-query", async (importOriginal) => ({
	...(await importOriginal<object>()),
	useMediaQuery: () => true,
}));
vi.mock("../../../commands/registry", () => ({ useCommandKey: () => undefined }));
vi.mock("../sidebar-collections", () => ({ SidebarCollections: () => null }));
vi.mock("../sidebar-series", () => ({ SidebarSeries: () => null }));
vi.mock("../sidebar-smart-shelves", () => ({ SidebarSmartShelves: () => null }));
vi.mock("../sidebar-goal-card", () => ({ SidebarGoalCard: () => null }));
vi.mock("../nav-items", async (importOriginal) => {
	const { LibraryBig, BarChart3 } = await import("lucide-react");
	return {
		...(await importOriginal<object>()),
		useNavBadges: () => ({}),
		useNavItems: () => [
			{ to: "/tabs/library", label: "Library", icon: LibraryBig },
			{ to: "/tabs/stats", label: "Stats", icon: BarChart3 },
		],
	};
});
vi.mock("../../../contexts/sync-context", () => ({ useSyncContext: () => ({}) }));
vi.mock("../../../services/social/cache", () => ({ useRefetchSocialOnForeground: () => {} }));
vi.mock("../../../services/social/inbox", () => ({ useUnreadCount: () => ({}) }));

const { DesktopSidebar } = await import("../DesktopSidebar");

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

async function sidebarAt(entry: string) {
	const root = createRootRoute({ component: () => <DesktopSidebar /> });
	const page = (path: string) =>
		createRoute({ getParentRoute: () => root, path, component: () => <Outlet /> });
	const router = createRouter({
		routeTree: root.addChildren([
			page("/tabs/library"),
			page("/tabs/library/collections/$id"),
			page("/tabs/stats"),
		]),
		history: createMemoryHistory({ initialEntries: [entry] }),
	});
	rendered = await render(<RouterProvider router={router} />);
	for (let i = 0; i < 5; i++) await flush();
	const link = (name: string) =>
		[...(rendered?.container.querySelectorAll("a") ?? [])].find(
			(a) => a.getAttribute("aria-label") === name || a.textContent === name,
		);
	return { current: (name: string) => link(name)?.getAttribute("aria-current") ?? null };
}

describe("the desktop sidebar's current page (LESE-338)", () => {
	it("on a collection page neither Library nor the logo is announced as current", async () => {
		const { current } = await sidebarAt("/tabs/library/collections/c1");
		expect(current("Library")).toBeNull();
		expect(current("Lesefluss")).toBeNull();
	});

	it("LESE-350: on a collection opened as the library's filter neither is announced as current", async () => {
		const { current } = await sidebarAt("/tabs/library?collection=c1");
		expect(current("Library")).toBeNull();
		expect(current("Lesefluss")).toBeNull();
	});

	it("on the library itself Library is the current page", async () => {
		const { current } = await sidebarAt("/tabs/library");
		expect(current("Library")).toBe("page");
	});
});
