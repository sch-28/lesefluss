import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Book } from "@/services/db/schema";
import { click, type Rendered, render } from "@/test/render";

const theme = vi.hoisted(() => ({ isEinkMode: false }));
vi.mock("@/contexts/theme-context", () => ({ useTheme: () => theme }));
vi.mock("@/contexts/sync-context-value", () => ({ useSyncContext: () => ({ isLoggedIn: true }) }));
const save = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/hooks", () => ({
	queryHooks: { useSetPageOptions: () => ({ mutate: save }) },
}));

const { PageLookRows, pageLookSummary } = await import("../page-look-rows");
const { lookOf, previewOf, previewPageLook, usePageLook } = await import("../use-page-look");

const book = {
	id: "scan",
	pageOptions: JSON.stringify({ direction: "ltr", coverAlone: true, contrast: 120 }),
	pageOptionsUpdatedAt: 0,
} as unknown as Book;

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	theme.isEinkMode = false;
	save.mockReset();
	previewPageLook(book.id, null);
});

function Shown() {
	const look = usePageLook(book);
	return <output>{`${look.colours ?? "original"} ${look.contrast} ${look.brightness}`}</output>;
}

const savedOptions = () => save.mock.calls.at(-1)?.[0]?.options;

describe("page colours rows", () => {
	it("save Dark with the book's other options, and syncing is said", async () => {
		view = await render(<PageLookRows book={book} />);
		expect(view.text()).toContain("Colours · syncs with the book");
		await click(view.getButton("Dark"));
		expect(savedOptions()).toMatchObject({ colours: "dark", contrast: 120, direction: "ltr" });
	});

	it("show a slider's value on the page while it moves and save it once let go", async () => {
		view = await render(
			<>
				<PageLookRows book={book} />
				<Shown />
			</>,
		);
		await act(async () => previewPageLook(book.id, { contrast: 150 }));
		expect(view.container.querySelector("output")?.textContent).toBe("original 150 100");
		expect(save).not.toHaveBeenCalled();
		view.unmount();
		view = undefined;
		expect(previewOf(book.id)).toBeNull();
	});

	it("save a slider step from the keyboard with the value it moved to", async () => {
		view = await render(<PageLookRows book={book} />);
		const thumb = view.container.querySelector<HTMLElement>("[role=slider][aria-label=Contrast]");
		await act(async () => {
			thumb?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
		});
		expect(savedOptions()).toMatchObject({ contrast: 125, direction: "ltr" });
	});

	it("show a dragged slider on the page and save it once, on release", async () => {
		view = await render(
			<>
				<PageLookRows book={book} />
				<Shown />
			</>,
		);
		const thumb = view.container.querySelector<HTMLElement>("[role=slider][aria-label=Contrast]");
		const root = thumb?.closest<HTMLElement>("[data-slot=slider]");
		if (!root) throw new Error("no slider");
		root.getBoundingClientRect = () =>
			({
				left: 0,
				width: 150,
				top: 0,
				height: 20,
				right: 150,
				bottom: 20,
				x: 0,
				y: 0,
				toJSON: () => ({}),
			}) as DOMRect;
		Object.assign(HTMLElement.prototype, {
			setPointerCapture() {},
			releasePointerCapture() {},
			hasPointerCapture: () => true,
		});
		const pointer = (type: string, clientX: number) =>
			new PointerEvent(type, { bubbles: true, clientX, pointerId: 1, button: 0 });
		await act(async () => {
			root.dispatchEvent(pointer("pointerdown", 75));
		});
		await act(async () => {
			root.dispatchEvent(pointer("pointermove", 120));
		});
		expect(view.container.querySelector("output")?.textContent).toBe("original 170 100");
		expect(save).not.toHaveBeenCalled();
		await act(async () => {
			root.dispatchEvent(pointer("pointerup", 120));
		});
		expect(save).toHaveBeenCalledTimes(1);
		expect(savedOptions()).toMatchObject({ contrast: 170, direction: "ltr" });
	});

	it("on e-ink, offer contrast alone", async () => {
		theme.isEinkMode = true;
		view = await render(<PageLookRows book={book} />);
		expect(view.container.querySelector("[data-appearance-row=page-colours]")).toBeNull();
		expect(view.container.querySelector("[data-appearance-row=page-brightness]")).toBeNull();
		expect(view.container.querySelector("[data-appearance-row=page-contrast]")).not.toBeNull();
	});

	it("offer only contrast on e-ink, whatever the book keeps", () => {
		const kept = { colours: "sepia" as const, contrast: 140, brightness: 80 };
		expect(lookOf(kept, true)).toEqual({ colours: null, contrast: 140, brightness: 100 });
		expect(lookOf(kept, false)).toEqual(kept);
		expect(lookOf({}, false)).toEqual({ colours: null, contrast: 100, brightness: 100 });
	});

	it("preview one book and leave another as it is", async () => {
		const other = { ...book, id: "other", pageOptions: null } as unknown as Book;
		function Other() {
			const look = usePageLook(other);
			return <output>{`${look.colours ?? "original"} ${look.contrast} ${look.brightness}`}</output>;
		}
		view = await render(<Other />);
		await act(async () => previewPageLook(book.id, { contrast: 150, colours: "dark" }));
		expect(view.container.querySelector("output")?.textContent).toBe("original 100 100");
	});

	it("sum up the look in the row that opens them", () => {
		const look = { colours: "sepia" as const, contrast: 100, brightness: 100 };
		expect(pageLookSummary(look, false)).toBe("Sepia");
		expect(pageLookSummary({ ...look, brightness: 90 }, false)).toBe("Sepia, adjusted");
		expect(pageLookSummary({ ...look, contrast: 130 }, true)).toBe("130%");
	});
});
