import type React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const appearance = vi.hoisted(() => ({
	fontSize: 18,
	fontFamily: "literata",
	font: { value: "literata", label: "Literata", stack: "Literata, serif" },
	fontChoices: [
		{ value: "literata", label: "Literata", stack: "Literata, serif" },
		{ value: "sans", label: "Sans", stack: "sans-serif" },
	] as { value: string; label: string; name?: string; stack: string }[],
	hyphenation: null,
	isBold: false,
	textAlign: "left",
	readingRuler: { isOn: false, lines: 1 },
	lineSpacing: 1.8,
	margin: 16,
	letterSpacing: 0,
	wordSpacing: 0,
	paragraphSpacing: 1.1,
	paginationStyle: "scroll",
	columns: "auto",
	textWidth: "medium",
	isMotionReduced: false,
	isEinkMode: false,
	adjustFontSize: vi.fn(),
	adjustLineSpacing: vi.fn(),
	adjustMargin: vi.fn(),
	adjustLetterSpacing: vi.fn(),
	adjustWordSpacing: vi.fn(),
	adjustParagraphSpacing: vi.fn(),
	resetTextSpacing: vi.fn(),
	applySpacingPreset: vi.fn(),
	setFontFamily: vi.fn(),
	setBold: vi.fn(),
	setTextAlign: vi.fn(),
	setReadingRuler: vi.fn(),
	setReadingRulerLines: vi.fn(),
	setPaginationStyle: vi.fn(),
	setColumns: vi.fn(),
	setTextWidth: vi.fn(),
}));
vi.mock("../../../hooks/use-appearance-settings", async (importActual) => ({
	...(await importActual<typeof import("../../../hooks/use-appearance-settings")>()),
	useAppearanceSettings: () => appearance,
}));
const themeState = vi.hoisted(() => ({
	theme: "light",
	activeSide: "light",
	appearanceMode: "system",
	customThemes: [] as unknown[],
	systemThemes: [] as unknown[],
	setTheme: vi.fn(),
	setAppearanceMode: vi.fn(),
}));
vi.mock("../../../contexts/theme-context", async (importActual) => ({
	...(await importActual<typeof import("../../../contexts/theme-context")>()),
	useTheme: () => ({ ...themeState, selectedTheme: themeState.theme }),
}));
const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

const platform = vi.hoisted(() => ({ hasReaderWindow: false }));
vi.mock("../../../services/reader-window", async (importActual) => ({
	...(await importActual<typeof import("../../../services/reader-window")>()),
	get IS_READER_WINDOW_SUPPORTED() {
		return platform.hasReaderWindow;
	},
}));
vi.mock("../brightness-control", () => ({
	BrightnessControl: () => <div data-testid="brightness-control" />,
	BrightnessSummary: () => <span>System</span>,
}));

const AppearancePopover = (await import("../appearance-popover")).default;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
	platform.hasReaderWindow = false;
	appearance.isEinkMode = false;
	appearance.paginationStyle = "scroll";
	Object.assign(themeState, {
		theme: "light",
		activeSide: "light",
		appearanceMode: "system",
		customThemes: [],
	});
});

const onOpenAllSettings = vi.fn();

async function mount(
	props: {
		viewRow?: React.ReactNode;
		hasTextRows?: boolean;
		pageOptions?: React.ReactNode;
		pageOrder?: { label: string; summary: string; rows: React.ReactNode };
		hasLayoutView?: boolean;
	} = {},
) {
	view = await render(
		<AppearancePopover
			open
			onOpenChange={vi.fn()}
			anchor={<span />}
			onOpenAllSettings={onOpenAllSettings}
			{...props}
		/>,
	);
	return document.body;
}

function buttonByText(body: HTMLElement, text: string) {
	const button = [...body.querySelectorAll<HTMLElement>("button")].find(
		(b) => b.textContent === text,
	);
	if (!button) throw new Error(`no ${text} button`);
	return button;
}

describe("AppearancePopover", () => {
	it("offers the current side's themes in one tap, and More themes opens Settings > Appearance", async () => {
		Object.assign(themeState, { theme: "polar-night", activeSide: "dark" });
		const onOpenChange = vi.fn();
		view = await render(
			<AppearancePopover
				open
				onOpenChange={onOpenChange}
				anchor={<span />}
				onOpenAllSettings={onOpenAllSettings}
			/>,
		);
		const theme = document.body.querySelector<HTMLElement>("[data-appearance-row=theme]");
		const cards = [...(theme?.querySelectorAll("button[aria-pressed]") ?? [])];
		expect(cards.map((b) => b.getAttribute("aria-label"))).toEqual([
			"Dark",
			"Polar Night",
			"Solarized Dark",
			"Terminal",
			"High contrast",
		]);
		const pressed = cards.filter((b) => b.getAttribute("aria-pressed") === "true");
		expect(pressed.map((b) => b.getAttribute("aria-label"))).toEqual(["Polar Night"]);
		await click(cards[3] as HTMLElement);
		expect(themeState.setTheme).toHaveBeenCalledWith("terminal");
		const more = theme?.querySelector<HTMLElement>("[data-testid=appearance-more-themes]");
		if (!more) throw new Error("no More themes");
		await click(more);
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/settings/appearance" });
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("switches Light, Dark and System in one tap, and offers the side's custom themes", async () => {
		const custom = (id: string, mode: string, name: string) => ({
			id,
			mode,
			name,
			colors: {
				background: "#101010",
				foreground: "#eeeeee",
				surface: "#202020",
				accent: "#ff8800",
			},
		});
		Object.assign(themeState, {
			theme: "dark",
			activeSide: "dark",
			customThemes: [custom("custom-a", "dark", "Night owl"), custom("custom-b", "light", "Paper")],
		});
		const body = await mount();
		const theme = body.querySelector<HTMLElement>("[data-appearance-row=theme]");
		const modes = [
			...(theme?.querySelectorAll<HTMLElement>("[data-testid=mode-switch] button") ?? []),
		];
		expect(modes.map((b) => b.textContent)).toEqual(["Light", "Dark", "System"]);
		await click(modes[0] as HTMLElement);
		expect(themeState.setAppearanceMode).toHaveBeenCalledWith("light");

		const cards = [...(theme?.querySelectorAll<HTMLElement>("button[aria-pressed]") ?? [])];
		expect(cards.map((b) => b.getAttribute("aria-label"))).toContain("Night owl");
		expect(cards.map((b) => b.getAttribute("aria-label"))).not.toContain("Paper");
		await click(cards.find((b) => b.getAttribute("aria-label") === "Night owl") as HTMLElement);
		expect(themeState.setTheme).toHaveBeenCalledWith("custom-a");
	});

	it("keeps the theme grid the same size on either side, so a mode switch moves no row", async () => {
		const cellsOn = async (side: "light" | "dark") => {
			Object.assign(themeState, {
				theme: side,
				activeSide: side,
				customThemes: [
					{
						id: "custom-a",
						mode: "dark",
						name: "Night owl",
						colors: {
							background: "#101010",
							foreground: "#eeeeee",
							surface: "#202020",
							accent: "#ff8800",
						},
					},
				],
			});
			const body = await mount();
			const grid = body.querySelector("[data-appearance-row=theme] .grid");
			const count = grid?.children.length;
			const cells = [...(grid?.children ?? [])];
			// Every cell's label reserves two lines, so long names change no row's height.
			for (const cell of cells) {
				const label = cell.lastElementChild;
				expect(label?.className, cell.textContent ?? "").toContain("min-h-[2lh]");
			}
			view?.unmount();
			view = undefined;
			return count;
		};
		const light = await cellsOn("light");
		expect(light).toBe(await cellsOn("dark"));
		expect(light).toBe(7);
	});

	it("disables the themes on e-ink, which sets its own look", async () => {
		appearance.isEinkMode = true;
		const body = await mount();
		const theme = body.querySelector<HTMLElement>("[data-appearance-row=theme]");
		const cards = [...(theme?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ?? [])];
		expect(cards.length).toBeGreaterThan(0);
		expect(cards.every((b) => b.disabled)).toBe(true);
		expect(body.textContent).toContain("set by E-ink display");
	});

	it("holds five rows: theme, font and size, spacing, layout, more settings", async () => {
		const body = await mount();
		const rows = [...body.querySelectorAll("[data-appearance-row]")].map((r) =>
			r.getAttribute("data-appearance-row"),
		);
		expect(rows).toEqual(["theme", "text", "spacing", "layout", "more"]);
		expect(body.textContent).toContain("applies to the whole app");
		for (const gone of ["Margins", "Bold text", "Justify text", "Reading ruler", "Word spacing"]) {
			expect(body.textContent).not.toContain(gone);
		}
		await click(buttonByText(body, "More settings"));
		expect(onOpenAllSettings).toHaveBeenCalledTimes(1);
	});

	it("puts a book's Show row second and keeps five rows by moving Spacing to Settings", async () => {
		const body = await mount({ viewRow: <div data-appearance-row="view" /> });
		const rows = [...body.querySelectorAll("[data-appearance-row]")].map((r) =>
			r.getAttribute("data-appearance-row"),
		);
		expect(rows).toEqual(["theme", "view", "text", "layout", "more"]);
	});

	it("in the Android app adds one Brightness row after the theme that opens the brightness controls, none on e-ink", async () => {
		platform.hasReaderWindow = true;
		const body = await mount();
		const rows = [...body.querySelectorAll("[data-appearance-row]")].map((r) =>
			r.getAttribute("data-appearance-row"),
		);
		expect(rows.slice(0, 2)).toEqual(["theme", "brightness"]);
		expect(body.querySelector("[data-testid=brightness-control]")).toBeNull();
		await click(body.querySelector<HTMLElement>("[data-appearance-row=brightness]") as HTMLElement);
		expect(body.querySelector("[data-testid=brightness-control]")).not.toBeNull();
		view?.unmount();
		appearance.isEinkMode = true;
		const eink = await mount();
		expect(eink.querySelector("[data-appearance-row=brightness]")).toBeNull();
	});

	it("in page view keeps theme, Show and more settings", async () => {
		const body = await mount({ viewRow: <div data-appearance-row="view" />, hasTextRows: false });
		const rows = [...body.querySelectorAll("[data-appearance-row]")].map((r) =>
			r.getAttribute("data-appearance-row"),
		);
		expect(rows).toEqual(["theme", "view", "more"]);
	});

	it("steps the text size by the setting's step", async () => {
		const body = await mount();
		const inc = body.querySelector<HTMLElement>('[aria-label="Increase text size"]');
		if (!inc) throw new Error("no text size stepper");
		await click(inc);
		expect(appearance.adjustFontSize).toHaveBeenCalledWith(expect.any(Number));
		expect(appearance.adjustFontSize.mock.calls[0]?.[0]).toBeGreaterThan(0);
	});

	it("shows the matching spacing preset and applies another in one save", async () => {
		const body = await mount();
		expect(buttonByText(body, "Normal").getAttribute("data-state")).toBe("on");
		await click(buttonByText(body, "Airy"));
		expect(appearance.applySpacingPreset).toHaveBeenCalledWith("airy");
	});

	it("selects no preset once spacing was fine-tuned in Settings", async () => {
		const saved = appearance.wordSpacing;
		appearance.wordSpacing = 0.2;
		try {
			const body = await mount();
			for (const label of ["Compact", "Normal", "Airy"]) {
				expect(buttonByText(body, label).getAttribute("data-state")).toBe("off");
			}
			expect(body.textContent).toContain("custom");
		} finally {
			appearance.wordSpacing = saved;
		}
	});

	it("switches between scroll and page", async () => {
		const body = await mount();
		expect(buttonByText(body, "Scroll").getAttribute("data-state")).toBe("on");
		await click(buttonByText(body, "Page"));
		expect(appearance.setPaginationStyle).toHaveBeenCalledWith("page");
	});

	it("a page book's More page options opens its own rows with the way back and to Reader settings", async () => {
		const body = await mount({
			viewRow: <div data-appearance-row="view" />,
			hasTextRows: false,
			pageOptions: <div data-appearance-row="direction" />,
		});
		expect(body.querySelector('[data-appearance-row="direction"]')).toBeNull();
		await click(buttonByText(body, "More page options"));
		const sub = body.querySelector('[data-testid="appearance-page-options"]');
		expect(sub?.querySelector('[data-appearance-row="direction"]')).not.toBeNull();
		await click(buttonByText(body, "Reader settings"));
		expect(onOpenAllSettings).toHaveBeenCalledTimes(1);
		const back = body.querySelector<HTMLElement>('[aria-label="Back to appearance"]');
		if (!back) throw new Error("no back button");
		await click(back);
		expect(body.querySelector('[data-testid="appearance-rows"]')).not.toBeNull();
	});

	it("opens a page book's Page order from More page options and comes back there (LESE-284)", async () => {
		const body = await mount({
			hasTextRows: false,
			pageOptions: <div data-appearance-row="rotation" />,
			pageOrder: {
				label: "Page order",
				summary: "",
				rows: <div data-appearance-row="direction" />,
			},
		});
		await click(buttonByText(body, "More page options"));
		expect(body.querySelector('[data-appearance-row="direction"]')).toBeNull();
		await click(buttonByText(body, "Page order"));
		const order = body.querySelector('[data-testid="appearance-page-order"]');
		expect(order?.querySelector('[data-appearance-row="direction"]')).not.toBeNull();
		const back = body.querySelector<HTMLElement>('[data-testid="appearance-page-order"] button');
		if (!back) throw new Error("no back button");
		await click(back);
		expect(body.querySelector('[data-testid="appearance-page-options"]')).not.toBeNull();
	});

	it("picks a font from the font list and returns to the rows", async () => {
		const body = await mount();
		const fontButton = body.querySelector<HTMLElement>('[aria-label^="Font: "]');
		if (!fontButton) throw new Error("no font button");
		await click(fontButton);
		const list = body.querySelector('[data-testid="appearance-fonts"]');
		expect(list).not.toBeNull();
		const serif = list?.querySelectorAll<HTMLElement>("button[aria-pressed]")[1];
		if (!serif) throw new Error("no second font");
		await click(serif);
		expect(appearance.setFontFamily).toHaveBeenCalledTimes(1);
		expect(body.querySelector('[data-testid="appearance-rows"]')).not.toBeNull();
	});

	it("offers Remove on an added font only and Add font at row size (LESE-416.3)", async () => {
		const choices = appearance.fontChoices;
		appearance.fontChoices = [
			...choices,
			{
				value: "font:abc",
				label: "My Font",
				name: "My Font",
				stack: '"LF Custom abc", sans-serif',
			},
		];
		try {
			const body = await mount();
			const fontButton = body.querySelector<HTMLElement>('[aria-label^="Font: "]');
			if (!fontButton) throw new Error("no font button");
			await click(fontButton);
			const list = body.querySelector('[data-testid="appearance-fonts"]');
			const removes = [...(list?.querySelectorAll("[aria-label^='Remove ']") ?? [])];
			expect(removes.map((b) => b.getAttribute("aria-label"))).toEqual(["Remove My Font"]);
			const add = [...(list?.querySelectorAll("button") ?? [])].find(
				(b) => b.textContent === "Add font",
			);
			expect(add?.querySelector("span")?.className).toContain("text-sm");
		} finally {
			appearance.fontChoices = choices;
		}
	});

	it("shows a long added font name whole, in its row and in the font list (LESE-416.3)", async () => {
		const name = "Adwaita Sans Extended Condensed Display";
		const custom = { value: "font:long", label: name, name, stack: '"LF Custom long", sans-serif' };
		const { font, fontFamily, fontChoices } = appearance;
		Object.assign(appearance, {
			font: custom,
			fontFamily: custom.value,
			fontChoices: [...fontChoices, custom],
		});
		try {
			const body = await mount();
			const fontButton = body.querySelector<HTMLElement>(`[aria-label="Font: ${name}"]`);
			if (!fontButton) throw new Error("no font button");
			const label = [...fontButton.querySelectorAll("span")].find((s) => s.textContent === name);
			expect(label?.className).toContain("break-words");
			expect(label?.className).not.toContain("truncate");
			await click(fontButton);
			const row = body.querySelector(`[data-testid="appearance-fonts"] [aria-label="${name}"]`);
			const listed = [...(row?.querySelectorAll("span") ?? [])].find((s) => s.textContent === name);
			expect(listed?.className).toContain("break-words");
			expect(listed?.className).not.toContain("truncate");
		} finally {
			Object.assign(appearance, { font, fontFamily, fontChoices });
		}
	});

	it("below 600 px keeps the Scroll/Page switch and offers no Columns or Text width (LESE-296)", async () => {
		const body = await mount();
		const row = body.querySelector("[data-appearance-row=layout]");
		expect(row?.tagName).toBe("DIV");
		expect(body.querySelector("[aria-label=Columns]")).toBeNull();
		expect(body.querySelector("[aria-label='Text width']")).toBeNull();
	});

	it("on a wide window Layout opens Scroll/Page, Columns and Text width, and Back returns (LESE-296)", async () => {
		appearance.paginationStyle = "page";
		const body = await mount({ hasLayoutView: true });
		const rows = [...body.querySelectorAll("[data-appearance-row]")].map((r) =>
			r.getAttribute("data-appearance-row"),
		);
		expect(rows).toEqual(["theme", "text", "spacing", "layout", "more"]);
		const row = body.querySelector<HTMLElement>("[data-appearance-row=layout]");
		expect(row?.textContent).toBe("LayoutPage, Auto columns, Medium");
		if (!row) throw new Error("no layout row");
		await click(row);
		const sub = body.querySelector("[data-testid=appearance-layout]");
		expect(sub?.querySelector("[aria-label=Layout]")).not.toBeNull();
		expect(sub?.querySelector("[aria-label='Text width']")).not.toBeNull();
		await click(buttonByText(body, "3"));
		expect(appearance.setColumns).toHaveBeenCalledWith("3");
		await click(buttonByText(body, "Wide"));
		expect(appearance.setTextWidth).toHaveBeenCalledWith("wide");
		const back = body.querySelector<HTMLElement>('[aria-label="Back to appearance"]');
		if (!back) throw new Error("no back button");
		await click(back);
		expect(body.querySelector('[data-testid="appearance-rows"]')).not.toBeNull();
	});

	it("stays open when a Layout pick's rebuild hands the focus to the book's view (LESE-296)", async () => {
		const onOpenChange = vi.fn();
		const book = document.createElement("div");
		book.dataset.testid = "reader-text";
		book.tabIndex = -1;
		document.body.append(book);
		view = await render(
			<AppearancePopover
				open
				onOpenChange={onOpenChange}
				anchor={<span />}
				onOpenAllSettings={onOpenAllSettings}
				hasLayoutView
			/>,
		);
		book.focus();
		await new Promise((r) => setTimeout(r, 50));
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
		book.remove();
	});

	it("in the scroll layout says Columns are for the page layout instead of offering them (LESE-296)", async () => {
		const body = await mount({ hasLayoutView: true });
		const row = body.querySelector<HTMLElement>("[data-appearance-row=layout]");
		expect(row?.textContent).toBe("LayoutScroll, Medium");
		if (!row) throw new Error("no layout row");
		await click(row);
		expect(body.querySelector("[aria-label=Columns]")).toBeNull();
		expect(body.querySelector("[data-testid=appearance-columns-note]")?.textContent).toBe(
			"Columns are for the page layout",
		);
		expect(body.querySelector("[aria-label='Text width']")).not.toBeNull();
	});
});
