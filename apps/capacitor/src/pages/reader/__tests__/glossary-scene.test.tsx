import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GlossaryEntry } from "@/services/db/schema";
import { type Rendered, render } from "@/test/render";

const info = vi.fn();
vi.mock("@/components/toast", () => ({ toast: { info } }));
const { GlossaryScene } = await import("../glossary-scene");
const { NameTally } = await import("../name-suggestions");

const text = `${"we met Darrow here. ".repeat(4)}${"then Sevro came. ".repeat(4)}`;
const words = { text, charOf: (word: number) => Math.min(word, text.length) };
const SEVRO_AT = text.indexOf("then");
const entry = (label: string) => ({ id: label, label, notes: null, bookId: "b1" }) as GlossaryEntry;

let view: Rendered | undefined;
let visible = { first: 0, last: 0 };
let readWord = 0;
let move: (() => void) | undefined;
const onAddName = vi.fn();
const api = {
	visibleWords: () => visible,
	onUserNavigate: (cb: (word: number, how: "settle") => void) => {
		move = () => cb(0, "settle");
		return () => {};
	},
};

async function show(entries: GlossaryEntry[]) {
	const tally = new NameTally(words);
	view = await render(
		<GlossaryScene
			bookId="b1"
			entries={entries}
			onOpen={vi.fn()}
			words={words}
			tally={tally}
			api={api}
			readWord={() => readWord}
			chapterStartOf={() => 0}
			onAddName={onAddName}
		/>,
	);
	await settle();
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(1000)));
const part = (id: string) => view?.container.querySelector(`[data-testid=glossary-${id}]`);

beforeEach(() => {
	vi.useFakeTimers();
	localStorage.clear();
	visible = { first: 0, last: SEVRO_AT - 2 };
	readWord = SEVRO_AT;
});
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("the glossary's scene", () => {
	it("lists who is on screen and follows the view", async () => {
		await show([entry("Sevro"), entry("Darrow")]);
		expect(part("scene")?.textContent).toContain("Darrow");
		expect(part("scene")?.textContent).not.toContain("Sevro");
		visible = { first: SEVRO_AT, last: text.length };
		await act(async () => move?.());
		expect(part("scene")?.textContent).toContain("Sevro");
	});

	it("says when nobody of the glossary is there, and shows no scene without entries", async () => {
		await show([entry("Mustang")]);
		expect(part("scene")?.textContent).toContain("No one from your glossary here.");
		view?.unmount();
		await show([]);
		expect(part("scene")).toBeNull();
	});

	it("suggests only names read so far, also while the view looks ahead", async () => {
		visible = { first: SEVRO_AT, last: text.length };
		await show([]);
		expect(part("suggestions")?.textContent).toContain("Darrow");
		expect(part("suggestions")?.textContent).not.toContain("Sevro");
		readWord = text.length;
		await act(async () => move?.());
		await settle();
		expect(part("suggestions")?.textContent).toContain("Sevro");
	});

	it("adds a name with one tap, and a dismissed one comes back with Undo", async () => {
		await show([]);
		await act(async () => view?.getButton("Add Darrow").click());
		expect(onAddName).toHaveBeenCalledWith("Darrow");
		expect(view?.getButton("Darrow added").getAttribute("aria-disabled")).toBe("true");
		await act(async () => view?.getButton("Darrow added").click());
		expect(onAddName).toHaveBeenCalledOnce();
		await act(async () =>
			view?.container.firstElementChild?.dispatchEvent(
				new PointerEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
			),
		);
		await act(async () => view?.getButton("Dismiss Darrow").click());
		expect(part("suggestions")).toBeNull();
		await act(async () => info.mock.calls[0][1].action.onClick());
		expect(part("suggestions")?.textContent).toContain("Darrow");
	});
});
