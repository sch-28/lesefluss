import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionWithCount } from "../../../services/db/queries/collections";
import { click, type Rendered, render } from "../../../test/render";

let collectionsData: CollectionWithCount[] | undefined;
const navigate = vi.fn();
let location: { pathname: string; search: Record<string, string> } = {
	pathname: "/tabs/library",
	search: {},
};

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useLocation: () => location,
	Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useCollections: () => ({ data: collectionsData }),
		useMoveCollection: () => ({ mutate: vi.fn() }),
		useAddBooksToCollection: () => ({ mutate: vi.fn() }),
	},
}));
vi.mock("../../collections/collection-actions", () => ({
	CollectionActions: () => null,
	indexBeside: () => 0,
}));
vi.mock("../../toast", () => ({ toast: { success: vi.fn() } }));
vi.mock("../../../services/social/collection-shares", () => ({
	useSharedCopyOwners: () => new Map([["b", "from Anna"]]),
}));

const { SidebarCollections } = await import("../sidebar-collections");
const { setSidebarShowsCounts } = await import("../sidebar-prefs");
const { activeCollectionId } = await import("../nav-items");

function collection(id: string): CollectionWithCount {
	return {
		id,
		name: `C ${id}`,
		sortOrder: 1,
		ordered: false,
		seriesKey: null,
		view: null,
		display: null,
		description: null,
		coverBookId: null,
		coverImage: null,
		sourceConnectorId: null,
		sourcePath: null,
		watched: false,
		deleted: false,
		createdAt: 1,
		updatedAt: 1,
		bookCount: 2,
	};
}

let rendered: Rendered | undefined;
beforeEach(() => {
	collectionsData = [collection("a"), collection("b")];
	localStorage.clear();
});
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

const optionsButton = (name: string) =>
	rendered?.container.querySelector<HTMLElement>(`button[aria-label="${name} options"]`);

describe("SidebarCollections", () => {
	it("shows each count at rest, with the options in the same slot", async () => {
		location = { pathname: "/tabs/library", search: { collection: "b" } };
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const slots = [
			...(rendered?.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-row-slot"]') ??
				[]),
		];
		expect(slots.map((s) => s.querySelector(".tabular-nums")?.textContent)).toEqual(["2", "2"]);
		for (const name of ["C a", "C b"]) {
			const menu = optionsButton(name);
			expect(menu?.closest('[data-testid="sidebar-row-slot"]')).not.toBeNull();
			expect(menu?.className).toMatch(/(^| )opacity-0( |$)/);
		}
	});

	it("marks the open collection with a fill, not a red text or bar", async () => {
		location = { pathname: "/tabs/library/collections/b", search: {} };
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const active = rendered?.container.querySelector<HTMLElement>('a[data-active="true"]');
		expect(active?.className).toContain("data-[active=true]:bg-sidebar-foreground/10");
		expect(active?.className).not.toMatch(/text-primary|before:/);
	});

	it("keeps an empty section's heading with its + always shown, and the section while loading", async () => {
		collectionsData = [];
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		expect(rendered?.container.querySelector('section[aria-label="Collections"]')).not.toBeNull();
		expect(rendered?.getButton("New collection").className).not.toMatch(/(^| )opacity-0( |$)/);
		await click(rendered?.getButton("New collection") as HTMLElement);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library/collections/new" });
		rendered?.unmount();
		collectionsData = undefined;
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		expect(rendered?.container.querySelector('section[aria-label="Collections"]')).not.toBeNull();
		expect(rendered?.getButton("New collection").className).toMatch(/(^| )opacity-0( |$)/);
	});

	it("under a mouse, keeps the + of a section with rows quiet until hover or keyboard focus", async () => {
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const create = rendered?.getButton("New collection") as HTMLElement;
		expect(create.className).toMatch(/(^| )opacity-0( |$)/);
		expect(create.className).toContain("group-hover/header:opacity-100");
		expect(create.className).toContain("focus-visible:opacity-100");
		expect(create.className).toContain("group-has-[:focus-visible]/header:opacity-100");
	});

	it("keeps the + tappable at rest and shown wherever hover is missing (LESE-384)", async () => {
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const create = rendered?.getButton("New collection") as HTMLElement;
		expect(create.className).not.toContain("pointer-events-none");
		expect(create.className).toContain("pointer-coarse:opacity-100");
		expect(create.className).toContain("[@media(hover:none)]:opacity-100");
	});

	it("collapsed with no collection, shows no rail icon", async () => {
		collectionsData = [];
		rendered = await render(<SidebarCollections isCollapsed onExpand={vi.fn()} />);
		expect(rendered?.container.innerHTML).toBe("");
	});

	it("collapses under its heading and stays collapsed when mounted again", async () => {
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const toggle = rendered?.getButton("Collections");
		expect(toggle?.getAttribute("aria-expanded")).toBe("true");
		await click(toggle as HTMLElement);
		expect(toggle?.getAttribute("aria-expanded")).toBe("false");
		expect(rendered?.container.querySelector("ul")?.hidden).toBe(true);
		rendered?.unmount();
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		expect(rendered?.getButton("Collections").getAttribute("aria-expanded")).toBe("false");
		expect(rendered?.container.querySelector("ul")?.hidden).toBe(true);
	});

	it("moves the current-page marker to the heading while its section is collapsed", async () => {
		location = { pathname: "/tabs/library/collections/b", search: {} };
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const toggle = rendered?.getButton("Collections") as HTMLElement;
		expect(toggle.dataset.active).toBe("false");
		await click(toggle);
		expect(toggle.dataset.active).toBe("true");
		expect(toggle.getAttribute("aria-current")).toBe("true");
		location = { pathname: "/tabs/library", search: {} };
		rendered?.unmount();
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		expect(rendered?.getButton("Collections").dataset.active).toBe("false");
	});

	it("hides the counts but keeps the options when counts are off", async () => {
		setSidebarShowsCounts(false);
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		expect(rendered?.container.querySelector(".tabular-nums")).toBeNull();
		expect(optionsButton("C a")).not.toBeNull();
	});

	it("tells a friend's shared list apart by who it is from", async () => {
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const names = [...(rendered?.container.querySelectorAll("a span.truncate") ?? [])];
		expect(names.map((n) => n.textContent)).toEqual(["C a", "C b from Anna"]);
	});

	it("offers one New collection entry, in the header", async () => {
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const buttons = [...(rendered?.container.querySelectorAll("button") ?? [])];
		const entries = buttons.filter(
			(b) =>
				b.getAttribute("aria-label") === "New collection" || b.textContent === "New collection",
		);
		expect(entries).toHaveLength(1);
	});

	it("opens a collection's page from its row and marks it there", async () => {
		location = { pathname: "/tabs/library/collections/b", search: {} };
		rendered = await render(<SidebarCollections isCollapsed={false} onExpand={vi.fn()} />);
		const links = [...(rendered?.container.querySelectorAll("a") ?? [])];
		expect(links.map((a) => [a.getAttribute("to"), a.getAttribute("data-active")])).toEqual([
			["/tabs/library/collections/$id", "false"],
			["/tabs/library/collections/$id", "true"],
		]);
	});
});

describe("activeCollectionId", () => {
	it("is the collection of its page, the pages under it and the filtered library", () => {
		expect(activeCollectionId("/tabs/library/collections/a1", {})).toBe("a1");
		expect(activeCollectionId("/tabs/library/collections/a1/edit", {})).toBe("a1");
		expect(activeCollectionId("/tabs/library", { collection: "a1" })).toBe("a1");
		expect(activeCollectionId("/tabs/library/collections/new", {})).toBeUndefined();
		expect(activeCollectionId("/tabs/library", {})).toBeUndefined();
		expect(activeCollectionId("/tabs/reader/x", { collection: "a1" })).toBeUndefined();
	});
});
