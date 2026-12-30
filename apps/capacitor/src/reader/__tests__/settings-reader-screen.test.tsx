import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../test/render";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
	...(await importOriginal<object>()),
	createFileRoute: () => (options: unknown) => ({
		options,
		useSearch: () => ({}),
		useNavigate: () => vi.fn(),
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
const appearance = vi.hoisted(() => ({
	values: {} as Record<string, unknown>,
	calls: [] as [string, unknown][],
}));
vi.mock("@/hooks/use-appearance-settings", async (importOriginal) => ({
	PAGE_TURN_REDUCE_MOTION_HINT: "",
	FONT_FAMILIES: [],
	hyphenates: (await importOriginal<typeof import("@/hooks/use-appearance-settings")>()).hyphenates,
	useAppearanceSettings: () =>
		new Proxy(
			{},
			{
				get: (_, key) => {
					const name = String(key);
					if (/^(set|adjust)/.test(name))
						return (value: unknown) => appearance.calls.push([name, value]);
					if (name === "fontChoices") return [];
					return name in appearance.values ? appearance.values[name] : 1;
				},
			},
		),
}));

const brightness = vi.hoisted(() => ({ props: null as { livePreview?: boolean } | null }));
vi.mock("@/services/reader-window", async (importActual) => ({
	...(await importActual<object>()),
	IS_READER_WINDOW_SUPPORTED: true,
}));
vi.mock("@/pages/reader/brightness-control", () => ({
	BrightnessControl: (props: { livePreview?: boolean }) => {
		brightness.props = props;
		return <div data-testid="brightness-control" />;
	},
}));

const route = (await import("@/routes/tabs/settings/reader")).Route as unknown as {
	options: { component: React.FC & { preload?: () => Promise<void> } };
};
const ReaderSettings = route.options.component;
await ReaderSettings.preload?.();

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	brightness.props = null;
	appearance.values = {};
	appearance.calls = [];
});

describe("Settings > Reader > Screen in the Android app (LESE-287)", () => {
	it("offers the reading brightness without changing the screen from Settings", async () => {
		view = await render(<ReaderSettings />);
		expect(view.text()).toContain("Brightness while reading");
		expect(view.container.querySelector("[data-testid=brightness-control]")).not.toBeNull();
		expect(brightness.props?.livePreview).toBe(false);
	});
});

describe("Settings > Reader > Layout (LESE-296)", () => {
	const segment = (group: string, label: string) => {
		const root = view?.container.querySelector(`[aria-label="${group}"]`);
		const item = [...(root?.querySelectorAll("button") ?? [])].find((b) => b.textContent === label);
		if (!item) throw new Error(`no ${label} in ${group}`);
		return item;
	};

	it("shows the stored Columns and Text width and writes a pick through the same setters as Aa", async () => {
		appearance.values = { paginationStyle: "page", columns: "2", textWidth: "wide" };
		view = await render(<ReaderSettings />);
		expect(segment("Columns", "2").getAttribute("data-state")).toBe("on");
		expect(segment("Text width", "Wide").getAttribute("data-state")).toBe("on");
		expect(segment("Columns", "Auto").getAttribute("data-state")).toBe("off");

		await click(segment("Columns", "3"));
		await click(segment("Text width", "Narrow"));
		expect(appearance.calls).toEqual([
			["setColumns", "3"],
			["setTextWidth", "narrow"],
		]);
	});

	it("says Columns are for the page layout while the book scrolls", async () => {
		appearance.values = { paginationStyle: "scroll", columns: "auto", textWidth: "medium" };
		view = await render(<ReaderSettings />);
		expect(view.text()).toContain("Columns are for the page layout");
	});
});

describe("Settings > Reader > Text size (LESE-416.3)", () => {
	it("shows the bare size, as Aa does, without a px unit", async () => {
		appearance.values = { fontSize: 23 };
		view = await render(<ReaderSettings />);
		expect(view.text()).toContain("23");
		expect(view.text()).not.toContain("23px");
		expect(view.text()).not.toContain("23 px");
	});
});

describe("Settings > Reader > Hyphenate (LESE-291)", () => {
	const hyphenSwitch = () => {
		const el = view?.container.querySelector<HTMLElement>("#reader-hyphenation");
		if (!el) throw new Error("no Hyphenate switch");
		return el;
	};

	it("shows justified text hyphenated until the switch is set, and writes the switch alone", async () => {
		appearance.values = { textAlign: "justify", hyphenation: null };
		view = await render(<ReaderSettings />);
		expect(view.text()).toContain("Hyphenate");
		expect(hyphenSwitch().getAttribute("aria-checked")).toBe("true");
		await click(hyphenSwitch());
		expect(appearance.calls).toEqual([["setHyphenation", false]]);
	});

	it("keeps an explicit choice whatever the alignment", async () => {
		appearance.values = { textAlign: "left", hyphenation: true };
		view = await render(<ReaderSettings />);
		expect(hyphenSwitch().getAttribute("aria-checked")).toBe("true");
	});
});
