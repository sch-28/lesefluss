import { act, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LONG_PRESS_MS } from "@/pages/reader/long-press";
import { render } from "@/test/render";
import { MARKS_SURFACE } from "../marks/draw-surface";
import { createMarksStore, type MarksStore } from "../marks/marks-store";
import { type PageDrawing, PageDrawingContext } from "../marks/page-drawing";
import { PageMenuHost, PageMenuMark } from "../page-menu";
import type { PageBookmark } from "../page-menu-items";
import type { PageSelectInput } from "../page-selection";
import type { PageText } from "../page-text";
import type { PageSelection } from "../page-text-layer";
import { usePagePresses } from "../use-page-presses";

const { tick, success } = vi.hoisted(() => ({ tick: vi.fn(), success: vi.fn() }));
vi.mock("@/services/haptics", () => ({ tick, confirmTick: () => {} }));
vi.mock("@/components/toast", () => ({ toast: { success, warning: () => {} } }));

beforeEach(() => {
	tick.mockClear();
	success.mockClear();
});

const RECT = { left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600 } as DOMRect;
/** The spread's other page, right of the first. */
const SECOND_RECT = { ...RECT, left: 410, right: 810 };
const onPageClick = vi.fn();
const isReleaseTaken = vi.fn();

type Mode = { isDrawing: boolean; isMenuOff: boolean };
const READING: Mode = { isDrawing: false, isMenuOff: false };

type PagesProps = {
	select: PageSelectInput | null;
	selection?: PageSelection | null;
	mode: Mode;
	text?: PageText | null;
};

function Pages({ select, selection = null, mode, text = null }: PagesProps) {
	const host = useRef<HTMLDivElement>(null);
	const { press, onContextMenu } = usePagePresses(host, { input: select, selection }, text, mode);
	return (
		<div
			ref={host}
			data-testid="host"
			onContextMenu={onContextMenu}
			onPointerDown={(e) => press.down({ x: e.clientX, y: e.clientY }, e.pointerType)}
			onPointerCancel={press.cancel}
			onPointerUp={(e) => isReleaseTaken(press.up({ x: e.clientX, y: e.clientY }, e.timeStamp))}
			onClick={onPageClick}
		>
			<div
				ref={(el) => {
					if (el) el.getBoundingClientRect = () => RECT;
				}}
				data-text-surface={4}
				{...{ [MARKS_SURFACE]: 4 }}
			>
				<PageMenuMark index={4} />
			</div>
			<div
				ref={(el) => {
					if (el) el.getBoundingClientRect = () => SECOND_RECT;
				}}
				{...{ [MARKS_SURFACE]: 5 }}
			>
				<PageMenuMark index={5} />
			</div>
			<button type="button">Next page</button>
		</div>
	);
}

function drawingOf(marks: MarksStore, calls: string[]): PageDrawing {
	return {
		marks,
		rotation: 0,
		isOn: false,
		isHidden: false,
		style: { tool: "pen", color: "blue", width: "medium" },
		canUndo: false,
		canRedo: false,
		start: () => void calls.push("start"),
		startNote(note) {
			calls.push("note");
			marks.openNote(note);
		},
		done: () => {},
		setStyle: () => {},
		toggleHidden: () => {},
		undo: () => {},
		redo: () => {},
		reveal: () => {},
	};
}

async function openPages({
	bookmark = { isOn: false, toggle: vi.fn() },
	select = null,
	selection,
	mode = READING,
	text,
}: {
	bookmark?: PageBookmark | null;
	select?: PageSelectInput | null;
	selection?: PageSelection;
	mode?: Mode;
	text?: PageText;
} = {}) {
	const calls: string[] = [];
	const marks = createMarksStore("b", {
		load: async () => [],
		add: async () => {},
		update: async () => {},
		setDeleted: async () => {},
	});
	const bookmarkOf = vi.fn(() => bookmark);
	const { container } = await render(
		<PageDrawingContext.Provider value={drawingOf(marks, calls)}>
			<PageMenuHost bookmarkOf={bookmarkOf}>
				<Pages select={select} selection={selection} mode={mode} text={text} />
			</PageMenuHost>
		</PageDrawingContext.Provider>,
	);
	const host = container.querySelector<HTMLElement>("[data-testid=host]") as HTMLElement;
	return { host, marks, calls, bookmark, bookmarkOf };
}

const menu = () => document.querySelector<HTMLElement>("[role=menu][data-state=open]");
const entries = () =>
	[...(menu()?.querySelectorAll("[role=menuitem]") ?? [])].map((el) => el.textContent);
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

async function send(el: Element, type: string, init: PointerEventInit) {
	const event = new PointerEvent(type, {
		bubbles: true,
		cancelable: true,
		clientX: 100,
		clientY: 150,
		...init,
	});
	await act(async () => {
		el.dispatchEvent(event);
	});
	return event;
}
const rightClick = (el: Element, init: PointerEventInit = {}) =>
	send(el, "contextmenu", { pointerType: "mouse", button: 2, ...init });
async function choose(name: string) {
	const item = [...(menu()?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])].find(
		(el) => el.textContent === name,
	);
	await act(async () => item?.click());
	await wait(20);
}

/** Whether lifting the finger over `el` is kept from tapping there. */
function isLiftDropped(el: Element) {
	const event = Object.assign(new Event("touchend", { bubbles: true, cancelable: true }), {
		touches: [],
	});
	el.dispatchEvent(event);
	return event.defaultPrevented;
}

describe("the page's menu (LESE-433)", () => {
	it("opens for a held finger with one tick, naming the page under it", async () => {
		const { host, bookmarkOf } = await openPages();
		await send(host, "pointerdown", { pointerType: "touch" });
		const system = await send(host, "contextmenu", { pointerType: "touch" });
		expect(system.defaultPrevented, "the system's menu never shows").toBe(true);
		expect(menu(), "the system's long press opens nothing itself").toBeNull();
		await wait(LONG_PRESS_MS + 40);
		expect(entries()).toEqual(["Bookmark this page", "Add note", "Draw"]);
		expect(menu()?.getAttribute("aria-label")).toBe("Page 5");
		expect(menu()?.hasAttribute("aria-labelledby")).toBe(false);
		expect(bookmarkOf).toHaveBeenCalledWith(4);
		expect(tick).toHaveBeenCalledOnce();
	});

	it("drops the tap of the finger that opened it, and only that one", async () => {
		const { host } = await openPages();
		const lift = () => isLiftDropped(host);
		const land = Object.assign(new Event("touchstart", { bubbles: true }), { touches: [{}] });
		host.dispatchEvent(land);
		expect(lift(), "no menu opened").toBe(false);
		await send(host, "pointerdown", { pointerType: "touch" });
		await wait(LONG_PRESS_MS + 40);
		expect(entries()).toHaveLength(3);
		expect(lift()).toBe(true);
		expect(lift(), "the next tap").toBe(false);
	});

	it.each([
		["the finger's touch was cancelled", "touchcancel", []],
		["its lift was missed", "touchstart", [{}]],
	])("keeps no later tap when %s", async (_, type, touches) => {
		const { host } = await openPages();
		await send(host, "pointerdown", { pointerType: "touch" });
		await wait(LONG_PRESS_MS + 40);
		expect(entries()).toHaveLength(3);
		const sendTouch = (name: string, points: object[]) => {
			const event = Object.assign(new Event(name, { bubbles: true, cancelable: true }), {
				touches: points,
			});
			host.dispatchEvent(event);
			return event.defaultPrevented;
		};
		sendTouch(type, touches);
		expect(sendTouch("touchend", [])).toBe(false);
	});

	it("opens for a right click at the pointer, with no tick, and for one from a browser that names no pointer", async () => {
		const { host } = await openPages();
		expect((await rightClick(host)).defaultPrevented).toBe(true);
		expect(entries()).toHaveLength(3);
		expect(tick).not.toHaveBeenCalled();
		await act(async () => {
			menu()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await wait(20);
		expect(menu()).toBeNull();
		await rightClick(host, { pointerType: "" });
		expect(entries()).toHaveLength(3);
	});

	it("leaves a right click on the selected word to the browser; one elsewhere closes the selection and opens it", async () => {
		const wordRect = { x: 0.2, y: 0.2, width: 0.1, height: 0.1 };
		const text = {
			rotation: 0,
			words: () => [{ text: "harbour", rects: [wordRect] }],
		} as unknown as PageText;
		const select: PageSelectInput = {
			isOpen: () => true,
			isOnWord: () => false,
			begin: () => false,
			extend: vi.fn(),
			settle: vi.fn(),
			close: vi.fn(),
		};
		const { host } = await openPages({
			text,
			select,
			selection: { page: 4, anchor: 0, focus: 0 },
		});
		expect((await rightClick(host)).defaultPrevented).toBe(false);
		expect(menu()).toBeNull();
		expect(select.close).not.toHaveBeenCalled();

		isReleaseTaken.mockClear();
		const off = { pointerType: "mouse", clientX: 300, clientY: 450 };
		await send(host, "pointerdown", off);
		expect((await rightClick(host, off)).defaultPrevented).toBe(true);
		expect(entries()).toHaveLength(3);
		expect(select.close).toHaveBeenCalledOnce();
		await send(host, "pointerup", off);
		expect(isReleaseTaken, "the release turns no page").toHaveBeenCalledWith(true);
		expect(select.settle).not.toHaveBeenCalled();
	});

	it("acts on the page of a spread that was pressed", async () => {
		const { host, marks, bookmarkOf } = await openPages();
		await rightClick(host, { clientX: 510 });
		expect(menu()?.getAttribute("aria-label")).toBe("Page 6");
		expect(bookmarkOf).toHaveBeenCalledWith(5);
		await choose("Add note");
		expect(marks.note()).toMatchObject({ page: 5, geom: { x: 2500, y: 2500 } });
	});

	it("opens for a right click after a finger's press was cancelled", async () => {
		const { host } = await openPages();
		await send(host, "pointerdown", { pointerType: "touch" });
		await send(host, "pointercancel", { pointerType: "touch" });
		await rightClick(host);
		expect(entries()).toHaveLength(3);
	});

	it("waits under a held finger until the page's words are read, so none is taken for empty page", async () => {
		let words: [] | null = null;
		const { host } = await openPages({ text: { words: () => words } as unknown as PageText });
		await send(host, "pointerdown", { pointerType: "touch" });
		await wait(LONG_PRESS_MS + 40);
		expect(menu()).toBeNull();
		words = [];
		await wait(140);
		expect(entries()).toHaveLength(3);
		expect(tick).toHaveBeenCalledOnce();
	});

	it("opens nothing once the finger left before the words were read", async () => {
		let words: [] | null = null;
		const { host } = await openPages({ text: { words: () => words } as unknown as PageText });
		await send(host, "pointerdown", { pointerType: "touch" });
		await wait(LONG_PRESS_MS + 40);
		await send(host, "pointerup", { pointerType: "touch" });
		words = [];
		await wait(140);
		expect(menu()).toBeNull();
	});

	it.each([
		["drawing", { isDrawing: true, isMenuOff: true }, true],
		["placing a comment", { isDrawing: false, isMenuOff: true }, false],
	])("stays closed while %s", async (_, mode, isPrevented) => {
		const { host } = await openPages({ mode });
		expect((await rightClick(host)).defaultPrevented).toBe(isPrevented);
		await send(host, "pointerdown", { pointerType: "touch" });
		await wait(LONG_PRESS_MS + 40);
		expect(menu()).toBeNull();
		expect(tick).not.toHaveBeenCalled();
	});

	it("leaves the browser its menu on a control and off the page", async () => {
		const { host } = await openPages();
		const button = host.querySelector("button") as HTMLElement;
		expect((await rightClick(button)).defaultPrevented).toBe(false);
		expect((await rightClick(host, { clientX: 900 })).defaultPrevented).toBe(false);
		expect(menu()).toBeNull();
	});

	it("has no bookmark on a page none can mark", async () => {
		const { host } = await openPages({ bookmark: null });
		await rightClick(host);
		expect(entries()).toEqual(["Add note", "Draw"]);
	});

	it("bookmarks the page and says so; a kept one is removed by the delete that offers Undo", async () => {
		const first = await openPages();
		onPageClick.mockClear();
		await rightClick(first.host);
		await choose("Bookmark this page");
		expect(first.bookmark?.toggle).toHaveBeenCalledOnce();
		expect(success).toHaveBeenCalledWith("Page 5 bookmarked");
		expect(onPageClick, "the menu's own presses never reach the pages").not.toHaveBeenCalled();
		const kept = await openPages({ bookmark: { isOn: true, toggle: vi.fn() } });
		await rightClick(kept.host);
		await choose("Remove bookmark");
		expect(kept.bookmark?.toggle).toHaveBeenCalledOnce();
		expect(success).toHaveBeenCalledOnce();
	});

	it("writes a note where the press was, and starts drawing", async () => {
		const { host, marks, calls } = await openPages();
		await rightClick(host);
		await choose("Add note");
		expect(calls).toEqual(["note"]);
		expect(marks.note()).toMatchObject({ page: 4, markId: null, text: "" });
		expect(marks.note()?.geom).toMatchObject({ x: 2500, y: 2500 });
		calls.length = 0;
		await rightClick(host);
		await choose("Draw");
		expect(calls).toEqual(["start"]);
	});

	it("offers to edit the note a press is on", async () => {
		const { host, marks } = await openPages();
		const geom = { x: 2400, y: 2400, w: 3500 };
		marks.add(4, { kind: "text", color: "pink", width: "thin", geom, text: "kept" });
		const note = document.createElement("div");
		note.setAttribute("data-note-id", marks.marksOn(4)[0].id);
		note.getBoundingClientRect = () =>
			({ left: 96, top: 144, right: 236, bottom: 200, width: 140, height: 56 }) as DOMRect;
		host.querySelector(`[${MARKS_SURFACE}]`)?.append(note);
		await rightClick(host);
		expect(entries()).toContain("Edit note");
		await choose("Edit note");
		expect(marks.note()).toMatchObject({ markId: marks.marksOn(4)[0].id, text: "kept" });
	});

	it("gives the focus back when it closes with nothing chosen", async () => {
		const { host } = await openPages();
		const button = host.querySelector("button") as HTMLElement;
		button.focus();
		await rightClick(host);
		await act(async () => {
			menu()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
		});
		await wait(20);
		expect(document.activeElement).toBe(button);
	});
});

const marks = () => [...document.querySelectorAll<HTMLElement>("[data-testid=page-menu-mark]")];
const placeOfMark = () => {
	const [mark] = marks();
	const page = mark?.closest(`[${MARKS_SURFACE}]`)?.getAttribute(MARKS_SURFACE);
	return mark && { page: Number(page), left: mark.style.left, top: mark.style.top };
};
const pressEscape = () =>
	act(async () => {
		menu()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
	});

describe("the open menu's spot and presses beside it (LESE-434)", () => {
	const root = document.documentElement;
	const finger = { pointerType: "touch", pointerId: 7, isPrimary: true };
	/** What lies at a point once the menu no longer holds the page inert. */
	let below: Element | null = null;
	const elementFromPoint = document.elementFromPoint;
	beforeEach(() => {
		document.elementFromPoint = () => (document.body.style.pointerEvents === "none" ? root : below);
	});
	afterEach(() => {
		document.elementFromPoint = elementFromPoint;
	});

	async function openWithMenu(options: Parameters<typeof openPages>[0] = {}) {
		const pages = await openPages(options);
		below = pages.host;
		await rightClick(pages.host);
		await wait(5);
		expect(document.body.style.pointerEvents, "the open menu holds the page inert").toBe("none");
		tick.mockClear();
		return pages;
	}
	const hold = async (at: { clientX: number; clientY: number }) => {
		await send(root, "pointerdown", { ...finger, ...at });
		await wait(LONG_PRESS_MS + 40);
	};

	it("marks the pressed spot of the page while the menu is open, for no pointer or screen reader", async () => {
		await openWithMenu();
		expect(marks()).toHaveLength(1);
		expect(placeOfMark()).toEqual({ page: 4, left: "25%", top: "25%" });
		expect(marks()[0].getAttribute("aria-hidden")).toBe("true");
		expect(marks()[0].className).toContain("pointer-events-none");
		await pressEscape();
		expect(marks()).toHaveLength(0);
	});

	it("loses the mark with a choice and with a press outside", async () => {
		const { host } = await openWithMenu();
		await choose("Bookmark this page");
		expect(marks()).toHaveLength(0);
		await rightClick(host);
		await wait(5);
		expect(marks()).toHaveLength(1);
		await send(root, "pointerdown", { pointerType: "mouse", isPrimary: true });
		expect(menu()).toBeNull();
		expect(marks()).toHaveLength(0);
	});

	it("moves to a finger held elsewhere, with a tick, and its lift neither closes nor chooses", async () => {
		const { marks: kept } = await openWithMenu();
		await hold({ clientX: 510, clientY: 450 });
		expect(menu()?.getAttribute("aria-label")).toBe("Page 6");
		expect(document.querySelectorAll("[role=menu]")).toHaveLength(1);
		expect(marks()).toHaveLength(1);
		expect(placeOfMark()).toEqual({ page: 5, left: "25%", top: "75%" });
		expect(tick).toHaveBeenCalledOnce();
		await send(root, "pointerup", finger);
		expect(isLiftDropped(root)).toBe(true);
		await wait(20);
		expect(entries()).toHaveLength(3);
		await choose("Add note");
		expect(kept.note()).toMatchObject({ page: 5, geom: { x: 2500, y: 7500 } });
	});

	it("moves again and again, and gives the focus back to where it was before the first", async () => {
		const { host } = await openPages();
		below = host;
		const button = host.querySelector("button") as HTMLElement;
		button.focus();
		await rightClick(host);
		await wait(5);
		for (const clientX of [200, 300]) {
			await hold({ clientX, clientY: 300 });
			await send(root, "pointerup", finger);
			await wait(20);
			expect(placeOfMark()?.left).toBe(`${clientX / 4}%`);
			expect(menu()?.contains(document.activeElement), "the moved menu has the focus").toBe(true);
		}
		await pressEscape();
		await wait(20);
		expect(document.activeElement).toBe(button);
	});

	it("moves to a right click elsewhere", async () => {
		const { host } = await openWithMenu();
		const at = { pointerType: "mouse", isPrimary: true, clientX: 300, clientY: 450 };
		await send(root, "pointerdown", { ...at, button: 2 });
		expect(document.body.style.pointerEvents, "the page takes the click's own menu").toBe("");
		await rightClick(host, at);
		expect(entries()).toHaveLength(3);
		expect(placeOfMark()).toEqual({ page: 4, left: "75%", top: "75%" });
	});

	it("stays for a tap until its click closes it, and the page sees no press", async () => {
		await openWithMenu();
		isReleaseTaken.mockClear();
		await send(root, "pointerdown", finger);
		await send(root, "pointerup", finger);
		await wait(LONG_PRESS_MS + 40);
		expect(placeOfMark()?.left).toBe("25%");
		expect(tick).not.toHaveBeenCalled();
		await act(async () => root.click());
		expect(menu()).toBeNull();
		expect(isReleaseTaken).not.toHaveBeenCalled();
	});

	it.each([
		["moves", (el: Element) => send(el, "pointermove", { ...finger, clientX: 140 })],
		[
			"is joined by a second",
			(el: Element) => send(el, "pointerdown", { ...finger, pointerId: 8, isPrimary: false }),
		],
		["is cancelled", (el: Element) => send(el, "pointercancel", finger)],
	])("does not follow a finger that %s", async (_, then) => {
		await openWithMenu();
		await send(root, "pointerdown", { ...finger, clientX: 200 });
		await then(root);
		await wait(LONG_PRESS_MS + 40);
		expect(placeOfMark()?.left).toBe("25%");
		expect(tick).not.toHaveBeenCalled();
	});

	it("closes for a hold beside the pages, or on a control over them, and its lift taps nothing", async () => {
		const { host } = await openWithMenu();
		await hold({ clientX: 900, clientY: 300 });
		expect(menu()).toBeNull();
		await send(root, "pointerup", finger);
		expect(isLiftDropped(root)).toBe(true);

		for (const over of [document.body, host.querySelector("button")]) {
			await rightClick(host);
			await wait(5);
			below = over;
			await hold({ clientX: 200, clientY: 300 });
			expect(menu()).toBeNull();
			expect(marks()).toHaveLength(0);
			await send(root, "pointerup", finger);
			expect(isLiftDropped(root)).toBe(true);
		}
		expect(tick).not.toHaveBeenCalled();
	});

	it("stays where it is for a finger held on one of its own entries", async () => {
		await openWithMenu();
		const item = menu()?.querySelector("[role=menuitem]") as HTMLElement;
		await send(item, "pointerdown", { ...finger, clientX: 200 });
		await wait(LONG_PRESS_MS + 40);
		expect(entries()).toHaveLength(3);
		expect(placeOfMark()?.left).toBe("25%");
		expect(tick).not.toHaveBeenCalled();
	});

	it("selects no word under a control over the page", async () => {
		const begin = vi.fn(() => true);
		const select: PageSelectInput = {
			isOpen: () => false,
			isOnWord: () => true,
			begin,
			extend: () => {},
			settle: () => {},
			close: () => {},
		};
		const { host } = await openWithMenu({ select });
		below = host.querySelector("button");
		await hold({ clientX: 200, clientY: 300 });
		expect(begin).not.toHaveBeenCalled();
		expect(menu()).toBeNull();
	});

	it("moves to a page only once its words are read", async () => {
		let words: [] | null = [];
		await openWithMenu({ text: { words: () => words } as unknown as PageText });
		words = null;
		await hold({ clientX: 200, clientY: 300 });
		expect(placeOfMark()?.left).toBe("25%");
		words = [];
		await wait(140);
		expect(placeOfMark()?.left).toBe("50%");
		expect(tick).toHaveBeenCalledOnce();
	});
});
