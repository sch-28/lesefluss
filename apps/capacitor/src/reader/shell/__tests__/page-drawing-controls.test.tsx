import { afterEach, describe, expect, it, vi } from "vitest";
import { click, render } from "../../../test/render";
import type { PageDrawing } from "../../pages/marks/page-drawing";
import { DrawHeaderActions } from "../draw-header-actions";
import type { DrawTurns } from "../draw-turns";
import { DrawDock, DrawRail } from "../page-drawing-controls";

const drawing = (isHidden = false) =>
	({
		isOn: true,
		isHidden,
		pageCount: 3,
		style: { tool: "pen", color: "yellow", width: "medium" },
		canUndo: false,
		canRedo: false,
		setStyle: vi.fn(),
		toggleHidden: vi.fn(),
		undo: vi.fn(),
		redo: vi.fn(),
		done: vi.fn(),
	}) as unknown as PageDrawing;

const AT = { pages: { shown: [1], count: 3 } };

describe("the drawing controls (LESE-413.10)", () => {
	it("the Marker shows a brush, not the text Highlight's highlighter, and says what it draws", async () => {
		const view = await render(
			<DrawRail drawing={drawing()} hasText turns={null} isRtl={false} {...AT} />,
		);
		const marker = view.getButton("Marker");
		expect(marker.querySelector("svg")?.getAttribute("class")).toContain("lucide-brush");
		expect(marker.querySelector(".lucide-highlighter")).toBeNull();
		expect(marker.title).toMatch(/see-through strokes.*To highlight text, select it/);
	});

	it("on pages without text (a comic, a scanned PDF) the Marker's hint says nothing of selecting text", async () => {
		const view = await render(
			<DrawRail drawing={drawing()} hasText={false} turns={null} isRtl={false} {...AT} />,
		);
		const marker = view.getButton("Marker");
		expect(marker.title).toBe("Marker draws see-through strokes.");
	});

	it("Hide and Show say they apply on all the reader's devices", async () => {
		const shown = await render(<DrawHeaderActions drawing={drawing()} />);
		expect(shown.queryButton("Hide drawings on all your devices")).not.toBeNull();
		const hidden = await render(<DrawHeaderActions drawing={drawing(true)} />);
		expect(hidden.queryButton("Show drawings on all your devices")).not.toBeNull();
	});
});

describe("the rail in a low window, a phone on its side (LESE-439.1)", () => {
	afterEach(() => vi.restoreAllMocks());
	const lowWindow = (isLow: boolean) =>
		vi.spyOn(window, "matchMedia").mockImplementation(
			(query) =>
				({
					matches: isLow && query.includes("max-height"),
					addEventListener() {},
					removeEventListener() {},
				}) as unknown as MediaQueryList,
		);

	it("keeps every tool one tap away instead of cutting the list off", async () => {
		lowWindow(true);
		const view = await render(
			<DrawRail drawing={drawing()} hasText turns={null} isRtl={false} {...AT} />,
		);
		expect(view.queryButton("Marker"), "no list that scrolls unseen").toBeNull();
		await click(view.container.querySelector('[data-testid="draw-tool"]') as HTMLElement);
		const named = [...document.body.querySelectorAll('[role="dialog"] button')].map(
			(b) => b.getAttribute("aria-label") ?? b.textContent?.trim(),
		);
		for (const tool of ["Pen", "Marker", "Arrow", "Note", "Select"])
			expect(
				named.some((name) => name?.startsWith(tool)),
				tool,
			).toBe(true);
	});

	it("lists every tool where there is room", async () => {
		lowWindow(false);
		const view = await render(
			<DrawRail drawing={drawing()} hasText turns={null} isRtl={false} {...AT} />,
		);
		for (const tool of ["Pen", "Marker", "Arrow", "Note", "Select"]) view.getButton(tool);
	});
});

describe("turning pages from the drawing tools (LESE-439.1)", () => {
	const turnsAt = (over: Partial<DrawTurns> = {}) => ({
		step: vi.fn(),
		turnTo: vi.fn(),
		isFirst: false,
		isLast: false,
		...over,
	});
	const isDisabled = (button: HTMLElement) => (button as HTMLButtonElement).disabled;

	it.each([
		"rail",
		"dock",
	])("the %s turns on and back, and stops at the ends (ac-1, ac-5)", async (where) => {
		const tools = (turns: DrawTurns | null) =>
			where === "rail" ? (
				<DrawRail drawing={drawing()} hasText turns={turns} isRtl={false} {...AT} />
			) : (
				<DrawDock drawing={drawing()} hasText turns={turns} isRtl={false} pageLabel="Page 2 of 3" />
			);
		const turns = turnsAt();
		const view = await render(tools(turns));
		await click(view.getButton("Next page"));
		await click(view.getButton("Previous page"));
		expect(vi.mocked(turns.step).mock.calls).toEqual([[1], [-1]]);
		await view.rerender(tools(turnsAt({ isFirst: true })));
		expect(isDisabled(view.getButton("Previous page"))).toBe(true);
		expect(isDisabled(view.getButton("Next page"))).toBe(false);
		await view.rerender(tools(turnsAt({ isLast: true })));
		expect(isDisabled(view.getButton("Previous page"))).toBe(false);
		expect(isDisabled(view.getButton("Next page"))).toBe(true);
		await view.rerender(tools(null));
		expect(view.queryButton("Next page"), "Scroll scrolls instead").toBeNull();
	});

	it("the rail's turns stay out of the part that scrolls in a low window", async () => {
		const view = await render(
			<DrawRail drawing={drawing()} hasText turns={turnsAt()} isRtl={false} {...AT} />,
		);
		const scrolls = (name: string) => !!view.getButton(name).closest(".overflow-y-auto");
		expect(["Pen", "Previous page", "Next page"].map(scrolls)).toEqual([true, false, false]);
	});

	it("right to left, the next page lies on the left", async () => {
		const view = await render(
			<DrawDock drawing={drawing()} hasText turns={turnsAt()} isRtl pageLabel="Page 2 of 3" />,
		);
		const names = [...view.container.querySelectorAll("button")].map((b) =>
			b.getAttribute("aria-label"),
		);
		expect(names.slice(0, 2)).toEqual(["Next page", "Previous page"]);
		expect(view.getButton("Next page").querySelector(".lucide-chevron-left")).not.toBeNull();
	});

	it("the rail says which page is drawn on, as the dock does (LESE-439)", async () => {
		const view = await render(
			<DrawRail drawing={drawing()} hasText turns={turnsAt()} isRtl={false} {...AT} />,
		);
		const rail = view.container.querySelector('[data-testid="draw-rail"]');
		expect(rail?.textContent).toBe("Page 2 of 32");
	});

	it("the rail names both pages of a spread (LESE-439)", async () => {
		const view = await render(
			<DrawRail
				drawing={drawing()}
				hasText
				turns={turnsAt()}
				isRtl={false}
				pages={{ shown: [1, 2], count: 10 }}
			/>,
		);
		const rail = view.container.querySelector('[data-testid="draw-rail"]');
		expect(rail?.textContent).toBe("Pages 2 and 3 of 102–3");
	});

	it("says that black draws light only while the pages are shown dark (LESE-439)", async () => {
		const picker = async (isBlackDrawnLight: boolean) => {
			const view = await render(
				<DrawRail
					drawing={{ ...drawing(), isBlackDrawnLight }}
					hasText
					turns={null}
					isRtl={false}
					{...AT}
				/>,
			);
			await click(view.getButton("Colour and width: Yellow, medium"));
			const text = document.querySelector("[data-slot=popover-content]")?.textContent;
			view.unmount();
			return text;
		};
		expect(await picker(true)).toContain("Black draws light on pages shown dark.");
		expect(await picker(false)).not.toContain("Black draws light");
	});

	it("names black, red and a colour of a later release (LESE-439.2)", async () => {
		const styled = (color: string) =>
			({ ...drawing(), style: { tool: "pen", color, width: "thin" } }) as unknown as PageDrawing;
		const view = await render(
			<DrawRail drawing={styled("teal")} hasText turns={null} isRtl={false} {...AT} />,
		);
		await click(view.getButton("Colour and width: Other colour, thin"));
		const colours = [...document.querySelectorAll("[data-testid^=draw-color-]")];
		expect(colours.map((c) => c.getAttribute("aria-label"))).toEqual([
			"Black",
			"Red",
			"Blue",
			"Green",
			"Yellow",
			"Pink",
		]);
		expect(colours.map((c) => c.getAttribute("aria-pressed"))).toEqual(Array(6).fill("false"));
	});
});
