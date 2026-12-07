import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShelfEntry } from "../../../pages/library/smart-shelves";
import { click, type Rendered, render } from "../../../test/render";

const setBuiltInPinned = vi.fn();
const navigate = vi.fn();
const shelves: Partial<ShelfEntry>[] = [
	{ id: "reading", name: "Reading", isBuiltIn: true, pinned: true },
	{ id: "unread", name: "Unread", isBuiltIn: true, pinned: false },
	{ id: "u1", name: "Mine", isBuiltIn: false, pinned: false },
];

vi.mock("@tanstack/react-router", () => ({
	useLocation: () => ({ pathname: "/tabs/library", search: { f: "enc-filter" } }),
	useNavigate: () => navigate,
	Link: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}));
vi.mock("../../../pages/library/use-smart-shelves", () => ({
	useSmartShelves: () => ({
		shelves,
		counts: new Map([
			["reading", 3],
			["unread", 0],
		]),
		setBuiltInPinned,
	}),
}));
vi.mock("../../smart-shelves/shelf-actions", () => ({
	ShelfActions: ({ shelf }: { shelf: ShelfEntry | null }) =>
		shelf ? <div data-testid="shelf-actions">{shelf.id}</div> : null,
}));

const { SidebarSmartShelves } = await import("../sidebar-smart-shelves");

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
	setBuiltInPinned.mockClear();
	navigate.mockClear();
});

const button = (label: string) =>
	rendered?.container.querySelector<HTMLElement>(`button[aria-label="${label}"]`) ?? null;
const pressable = (label: string) => {
	const el = button(label);
	if (!el) throw new Error(`no button "${label}"`);
	return el;
};
const slots = () => [
	...(rendered?.container.querySelectorAll<HTMLElement>('[data-testid="sidebar-row-slot"]') ?? []),
];

describe("SidebarSmartShelves", () => {
	it("gives built-in and own shelves the same options menu, no direct pin button", async () => {
		rendered = await render(<SidebarSmartShelves isCollapsed={false} onExpand={vi.fn()} />);
		for (const label of ["Reading options", "Unread options", "Mine options"]) {
			expect(button(label)).not.toBeNull();
		}
		expect(button("Unpin Reading")).toBeNull();
		expect(button("Pin Unread")).toBeNull();
		expect(rendered?.container.querySelector("svg.lucide-pin")).toBeNull();
	});

	it("shows the count at rest and crossfades it with the menu in one fixed slot", async () => {
		rendered = await render(<SidebarSmartShelves isCollapsed={false} onExpand={vi.fn()} />);
		for (const slot of slots()) {
			expect(slot.className).toContain("w-8");
			expect(slot.className).toContain("absolute");
			const [count, menu] = [...slot.children] as HTMLElement[];
			for (const part of [count, menu]) {
				expect(part.className).toContain("[grid-area:1/1]");
				expect(part.className).not.toMatch(
					/(^| )(hidden|group-hover:(flex|inline-flex|block))( |$)/,
				);
			}
			expect(count.className).toContain("group-hover:opacity-0");
			expect(menu.className).toMatch(/(^| )opacity-0( |$)/);
			expect(menu.className).toContain("group-hover:opacity-100");
			expect(menu.className).toContain("group-has-[:focus-visible]:opacity-100");
		}
	});

	it("shows every count, zero too, and no pinned dot or second create row", async () => {
		rendered = await render(<SidebarSmartShelves isCollapsed={false} onExpand={vi.fn()} />);
		const counts = slots().map((s) => s.querySelector(".tabular-nums")?.textContent);
		expect(counts).toEqual(["3", "0", "0"]);
		expect(rendered?.container.querySelector('[aria-label="Pinned"]')).toBeNull();
		expect(rendered?.container.textContent).not.toContain("Save current filter");
		expect(button("New smart shelf")).not.toBeNull();
	});

	it("opens a built-in shelf's menu, where its Pin lives", async () => {
		rendered = await render(<SidebarSmartShelves isCollapsed={false} onExpand={vi.fn()} />);
		await click(pressable("Reading options"));
		expect(rendered?.container.querySelector("[data-testid=shelf-actions]")?.textContent).toBe(
			"reading",
		);
	});

	it("keeps the header's + hidden at rest, revealed on header hover or keyboard focus", async () => {
		rendered = await render(<SidebarSmartShelves isCollapsed={false} onExpand={vi.fn()} />);
		const create = pressable("New smart shelf").className;
		expect(create).toMatch(/(^| )opacity-0( |$)/);
		expect(create).toContain("group-hover/header:opacity-100");
		expect(create).toContain("focus-visible:opacity-100");
	});

	it("opens the New smart shelf page from the library's current filter", async () => {
		rendered = await render(<SidebarSmartShelves isCollapsed={false} onExpand={vi.fn()} />);
		await click(pressable("New smart shelf"));
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/shelves/new",
			search: { f: "enc-filter" },
		});
	});
});
