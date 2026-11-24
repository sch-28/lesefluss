import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import type { BookModel } from "../../model/book-model";
import type { PositionController } from "../../position/controller";
import type { LayoutView } from "../use-layout-view";
import { useWordTap } from "../use-word-tap";

vi.mock("@/pages/reader/dictionary-modal", () => ({
	default: ({
		word,
		onAddToGlossary,
		onSearch,
	}: {
		word: string | null;
		onAddToGlossary: (word: string) => void;
		onSearch: (word: string) => void;
	}) =>
		word ? (
			<>
				<output data-testid="dictionary">{word}</output>
				<button type="button" onClick={() => onAddToGlossary(word)}>
					Add to glossary
				</button>
				<button type="button" onClick={() => onSearch(word)}>
					Search in book
				</button>
			</>
		) : null,
}));

type Listener = (word: number, source: string) => void;

const text = "One “quick,” brown fox.";
const model = { text, wordChars: Int32Array.from([0, 4, 13, 19]) } as unknown as BookModel;

function fakes() {
	const listeners = new Set<Listener>();
	let browsing = false;
	const controller = {
		tapWord: vi.fn((word: number) => {
			if (!browsing) for (const listener of listeners) listener(word, "word-tap");
		}),
		browseAnchor: () => (browsing ? { word: 0, offsetPx: 0 } : null),
		subscribe: (listener: Listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
	const setActiveWord = vi.fn();
	const view = { decorations: { setActiveWord } } as unknown as LayoutView;
	return {
		controller,
		view,
		setActiveWord,
		browse: (is: boolean) => {
			browsing = is;
		},
		emit: (word: number, source: string) => {
			for (const listener of listeners) listener(word, source);
		},
	};
}

let tap: (word: number) => void = () => {};
const onAddToGlossary = vi.fn();
const onSearch = vi.fn();
let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

async function mount(f: ReturnType<typeof fakes>, isVoiceOn = false) {
	function Probe() {
		const taps = useWordTap(f.view, f.controller as unknown as PositionController, model, {
			language: "en",
			isVoiceOn,
			theme: "light",
			onAddToGlossary,
			onSearch,
		});
		tap = taps.wordTap;
		return taps.dictionary;
	}
	rendered = await render(<Probe />);
	return rendered;
}
const tapNow = (word: number) =>
	act(async () => {
		tap(word);
	});
const lookedUp = () => rendered?.container.querySelector("[data-testid=dictionary]")?.textContent;

describe("word taps on the new reader, as on the classic reader", () => {
	it("a tap saves and underlines the word; a second tap looks it up without punctuation and saves nothing", async () => {
		const f = fakes();
		await mount(f);
		await tapNow(1);
		expect(f.controller.tapWord).toHaveBeenCalledWith(1);
		expect(f.setActiveWord).toHaveBeenLastCalledWith(1);
		expect(lookedUp()).toBeUndefined();

		await tapNow(1);
		expect(f.controller.tapWord).toHaveBeenCalledTimes(1);
		expect(lookedUp()).toBe("quick");
	});

	it("the dictionary adds the word to the glossary or searches the book for it, and closes, as on the classic reader", async () => {
		const f = fakes();
		await mount(f);
		const press = (name: string) =>
			act(async () => {
				for (const button of rendered?.container.querySelectorAll("button") ?? [])
					if (button.textContent === name) button.click();
			});
		await tapNow(2);
		await tapNow(2);
		await press("Add to glossary");
		expect(onAddToGlossary).toHaveBeenCalledWith("brown");
		expect(lookedUp()).toBeUndefined();
		await tapNow(2);
		await press("Search in book");
		expect(onSearch).toHaveBeenCalledWith("brown");
		expect(lookedUp()).toBeUndefined();
	});

	it("a tap on another word moves the mark there instead of looking up", async () => {
		const f = fakes();
		await mount(f);
		await tapNow(1);
		await tapNow(2);
		expect(f.controller.tapWord).toHaveBeenCalledTimes(2);
		expect(f.setActiveWord).toHaveBeenLastCalledWith(2);
		expect(lookedUp()).toBeUndefined();
	});

	it("browsing, a second tap only moves the browsed spot again, never the dictionary", async () => {
		const f = fakes();
		await mount(f);
		f.browse(true);
		await tapNow(1);
		await tapNow(1);
		expect(f.controller.tapWord).toHaveBeenCalledTimes(2);
		expect(lookedUp()).toBeUndefined();
	});

	it("a scroll that moves the position drops the mark, so the next tap saves again", async () => {
		const f = fakes();
		await mount(f);
		await tapNow(1);
		await act(async () => f.emit(3, "scroll"));
		expect(f.setActiveWord).toHaveBeenLastCalledWith(null);
		await tapNow(1);
		expect(f.controller.tapWord).toHaveBeenCalledTimes(2);
		expect(lookedUp()).toBeUndefined();
	});

	it("while the voice reads, its underline stays; a second tap looks up even after the voice moved on", async () => {
		const f = fakes();
		await mount(f, true);
		await tapNow(1);
		expect(f.setActiveWord).not.toHaveBeenCalled();
		await act(async () => f.emit(2, "read-aloud"));
		await tapNow(1);
		expect(f.controller.tapWord).toHaveBeenCalledTimes(1);
		expect(lookedUp()).toBe("quick");
	});

	it("browsing, a tap leaves no mark, so after Back a tap on that word saves it", async () => {
		const f = fakes();
		await mount(f);
		f.browse(true);
		await tapNow(1);
		expect(f.setActiveWord).not.toHaveBeenCalled();
		f.browse(false);
		await tapNow(1);
		expect(f.controller.tapWord).toHaveBeenCalledTimes(2);
		expect(lookedUp()).toBeUndefined();
	});
});
