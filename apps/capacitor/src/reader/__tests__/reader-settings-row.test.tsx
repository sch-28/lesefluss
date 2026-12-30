import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../test/render";

const search = vi.hoisted(() => ({ value: {} as { labs?: "1" } }));
const navigate = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({
		options,
		useSearch: () => search.value,
		useNavigate: () => navigate,
	}),
}));
vi.mock("@/components/app-shell/page-header", () => ({
	PageHeader: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock("@/pages/settings/reader-preview", () => ({ default: () => null }));
vi.mock("@/components/appearance-pickers", () => ({ FontCards: () => null }));
vi.mock("@/components/rsvp-pickers", () => ({
	ModeCards: () => null,
	PAGINATION_STYLE_OPTIONS: [],
}));
vi.mock("@/components/settings/text-spacing-rows", () => ({ TextSpacingRows: () => null }));
vi.mock("@/hooks/use-appearance-settings", () => ({
	PAGE_TURN_REDUCE_MOTION_HINT: "",
	FONT_FAMILIES: [],
	hyphenates: () => false,
	useAppearanceSettings: () =>
		new Proxy(
			{ fontChoices: [] },
			{
				get: (target, key) =>
					key in target
						? target[key as keyof typeof target]
						: /^(set|adjust)/.test(String(key))
							? () => {}
							: 1,
			},
		),
}));

const route = (await import("@/routes/tabs/settings/reader")).Route as unknown as {
	options: { component: React.FC & { preload?: () => Promise<void> }; validateSearch?: unknown };
};
const ReaderSettings = route.options.component;
// Route files are code-split, so the component is lazy: load it before rendering.
await ReaderSettings.preload?.();

let view: Rendered | undefined;

beforeEach(() => {
	localStorage.clear();
	search.value = {};
	navigate.mockClear();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("Settings > Reader after the flip (LESE-302.6)", () => {
	it("has no Labs section and no reader switch, even from the old unlock link with the old keys stored", async () => {
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:labs-new-reader", "0");
		search.value = { labs: "1" };
		view = await render(<ReaderSettings />);
		await flush();
		expect(route.options.validateSearch).toBeUndefined();
		expect(view.text()).not.toContain("Labs");
		expect(view.text()).not.toContain("New reader");
		expect(view.container.querySelector("#labs-new-reader")).toBeNull();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("keeps Book formatting", async () => {
		view = await render(<ReaderSettings />);
		expect(view.container.querySelector('[aria-label="Book formatting"]')).not.toBeNull();
	});
});
