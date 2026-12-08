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

let hasFinePointer = true;
vi.mock("../../../hooks/use-media-query", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../../hooks/use-media-query")>();
	return {
		...actual,
		useMediaQuery: (query: string) => query !== actual.FINE_POINTER_QUERY || hasFinePointer,
	};
});
vi.mock("../../../commands/registry", () => ({ useCommandKey: () => undefined }));
vi.mock("../sidebar-collections", () => ({ SidebarCollections: () => null }));
vi.mock("../sidebar-series", () => ({ SidebarSeries: () => null }));
vi.mock("../sidebar-smart-shelves", () => ({ SidebarSmartShelves: () => null }));
vi.mock("../sidebar-goal-card", () => ({
	SidebarGoalCard: () => <button type="button" aria-label="Today's goal" />,
}));
vi.mock("../sidebar-profile", () => ({
	SidebarProfile: ({ isCollapsed }: { isCollapsed: boolean }) => (
		<a href="/profile" aria-label="Your profile: Mara" data-collapsed={isCollapsed}>
			Mara
		</a>
	),
}));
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

describe("the desktop sidebar's footer (LESE-369, LESE-401)", () => {
	const footer = () =>
		rendered?.container.querySelector<HTMLElement>('[data-testid="sidebar-footer"]');
	const tools = () =>
		rendered?.container.querySelector<HTMLElement>('[data-testid="sidebar-tools"]');
	const names = (root: HTMLElement | null | undefined, selector: string) =>
		[...(root?.querySelectorAll(selector) ?? [])].map((el) => el.getAttribute("aria-label"));

	afterEach(() => localStorage.removeItem("sidebar-collapsed"));

	it("puts the profile row above one tight, left-aligned tool row", async () => {
		await sidebarAt("/tabs/library");
		expect(names(footer(), "a, button")).toEqual([
			"Your profile: Mara",
			"Today's goal",
			"Command palette",
			"Keyboard shortcuts",
		]);
		expect(tools()?.className).toContain("items-center");
		expect(tools()?.className).toContain("gap-2");
		expect(tools()?.className).not.toMatch(/justify-between|flex-col/);
		expect(footer()?.innerHTML).not.toContain("ml-auto");
		for (const b of tools()?.querySelectorAll<HTMLButtonElement>("button[title]") ?? []) {
			expect(b.title).toBe(b.getAttribute("aria-label"));
			expect(b.textContent).toBe("");
		}
	});

	it("moves the collapse control into the header beside the logo", async () => {
		await sidebarAt("/tabs/library");
		const logo = [...(rendered?.container.querySelectorAll("a") ?? [])].find(
			(a) => a.getAttribute("aria-label") === "Lesefluss",
		);
		const header = logo?.parentElement;
		expect(names(header, "button")).toEqual(["Collapse sidebar"]);
		expect(footer()?.querySelector('[aria-label="Collapse sidebar"]')).toBeNull();
	});

	it("collapsed, stacks the avatar and the three tools, each named, and expands from the header", async () => {
		localStorage.setItem("sidebar-collapsed", "true");
		await sidebarAt("/tabs/library");
		expect(tools()?.className).toContain("flex-col");
		expect(names(footer(), "a, button")).toEqual([
			"Your profile: Mara",
			"Today's goal",
			"Command palette",
			"Keyboard shortcuts",
		]);
		const expand = rendered?.container.querySelector('button[aria-label="Expand sidebar"]');
		expect(names(expand?.parentElement, "a, button")).toEqual(["Expand sidebar"]);
	});

	it("shows neither keyboard tool on a touch screen (LESE-384)", async () => {
		hasFinePointer = false;
		await sidebarAt("/tabs/library");
		hasFinePointer = true;
		expect(names(tools(), "button")).toEqual(["Today's goal"]);
	});

	it("marks the current page with a soft fill, not a red text or bar", async () => {
		await sidebarAt("/tabs/library");
		const library = [...(rendered?.container.querySelectorAll("a") ?? [])].find(
			(a) => a.getAttribute("aria-current") === "page" && a.textContent === "Library",
		);
		expect(library?.className).toContain("data-[active=true]:before:bg-sidebar-foreground/10");
		expect(library?.className).not.toMatch(/text-primary|before:bg-primary/);
	});
});
