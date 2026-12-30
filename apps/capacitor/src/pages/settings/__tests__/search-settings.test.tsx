import type React from "react";
import { act, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TextIndexStatus } from "../../../services/search/text-index";
import { click, flush, type Rendered, render } from "../../../test/render";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));

const index = vi.hoisted(() => ({
	status: vi.fn<() => Promise<TextIndexStatus>>(),
	setEnabled: vi.fn<(enabled: boolean) => Promise<void>>(),
	subscribe: vi.fn(() => () => {}),
}));
vi.mock("@/services/search/text-index", () => ({ textIndex: index }));

const { Route } = await import("../../../routes/tabs/settings/search");
type Page = { options: { component: React.ComponentType & { preload?: () => Promise<void> } } };

const STATUS: TextIndexStatus = {
	available: true,
	enabled: true,
	building: true,
	counts: { books: { searchable: 12, total: 40 }, chapters: { searchable: 0, total: 0 } },
	sizeBytes: 3_500_000,
};

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
});

async function renderPage() {
	const Component = (Route as unknown as Page).options.component;
	await act(async () => {
		await Component.preload?.();
	});
	view = await render(
		<Suspense fallback={null}>
			<Component />
		</Suspense>,
	);
	await flush();
	return view;
}

describe("Settings > Search", () => {
	it("shows how many books are searchable so far and the index size", async () => {
		index.status.mockResolvedValue(STATUS);
		const page = await renderPage();
		expect(page.text()).toContain("Search inside book text");
		expect(page.text()).toContain("12 of 40 books");
		expect(page.text()).toContain(
			"Search finds words inside these so far; the rest are indexed in the background",
		);
		expect(page.text()).toMatch(/3\.\d MB/);
	});

	it("counts chapters apart from books when there are any", async () => {
		index.status.mockResolvedValue({
			...STATUS,
			building: false,
			counts: { books: { searchable: 40, total: 40 }, chapters: { searchable: 5, total: 9 } },
		});
		const page = await renderPage();
		expect(page.text()).toContain("40 of 40 books, 5 of 9 series chapters");
		expect(page.text()).toContain("Search finds words inside these so far");
	});

	it("turns the index off from the switch", async () => {
		index.status.mockResolvedValue(STATUS);
		index.setEnabled.mockResolvedValue();
		const page = await renderPage();
		const toggle = page.container.querySelector<HTMLElement>("#search-book-text");
		expect(toggle).not.toBeNull();
		await click(toggle as HTMLElement);
		expect(index.setEnabled).toHaveBeenCalledWith(false);
	});

	it("says book text search is not available, with the switch off and disabled", async () => {
		index.status.mockResolvedValue({ ...STATUS, available: false, sizeBytes: 0 });
		const page = await renderPage();
		expect(page.text()).toMatch(/Not available (in this browser|on this device)/);
		expect(page.text()).not.toContain("Index size");
		const toggle = page.container.querySelector<HTMLElement>("#search-book-text");
		expect(toggle?.getAttribute("aria-checked")).toBe("false");
		expect(toggle?.hasAttribute("disabled")).toBe(true);
	});
});
