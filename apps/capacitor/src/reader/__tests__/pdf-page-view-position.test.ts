// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { PageMap } from "@/services/page-maps/build";
import type { PageAnchor } from "@/services/reader-view";
import { fakeClock } from "../position/__tests__/fakes";
import { createPositionController } from "../position/controller";
import type { SaveWriter } from "../position/save-writer";
import { linkedPages, type ShownPage } from "../shell/layout-views/page-positions";
import { attachPagesView } from "../shell/layout-views/pages";

/** Six pages of 100 words; page 3 is a figure the text does not hold. */
const MAP: PageMap = {
	starts: [0, 100, 200, null, 300, 400],
	status: ["lead", "lead", "lead", "unlinked", "lead", "lead"],
};

function spyWriter() {
	const saves: { word: number; source: string }[] = [];
	const writer: SaveWriter = {
		save: (word, source) => void saves.push({ word, source }),
		flush: () => Promise.resolve(true),
		adopt() {},
		lowered: () => false,
		dispose: () => Promise.resolve(),
	};
	return { writer, saves };
}

function open({
	word = 250,
	map = MAP as PageMap | null,
	resumeAt = null as PageAnchor | null,
} = {}) {
	const clock = fakeClock();
	const { writer, saves } = spyWriter();
	const controller = createPositionController({
		word,
		wordCount: 500,
		writer,
		now: clock.now,
		detectSkims: false,
	});
	const shown = vi.fn<(page: ShownPage) => void>();
	const local = vi.fn<(anchor: PageAnchor | null) => void>();
	const view = attachPagesView(controller, linkedPages(6, map), {
		onShow: shown,
		onLocal: local,
		resumeAt,
	});
	const last = () => shown.mock.lastCall?.[0];
	return { controller, view, saves, last, local, clock };
}

describe("a PDF's pages on the book's words", () => {
	it("C9: opens on the page that holds the saved word, marks that word, and writes nothing", () => {
		const { saves, last } = open({ word: 250 });
		expect(last()).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		expect(saves).toEqual([]);
	});

	it("C9c: a relayout, a re-attach and a Back outside browse write nothing", () => {
		const { controller, saves, last } = open({ word: 250 });
		controller.relayout();
		controller.back();
		attachPagesView(controller, linkedPages(6, MAP), { onShow: () => {} }).detach();
		expect(last()?.position).toBe(250);
		expect(controller.kept().word).toBe(250);
		expect(saves).toEqual([]);
	});

	it("C9d: a turn onto a linked page saves the word it starts with, and the reader's word is that one", () => {
		const { controller, view, saves, last } = open({ word: 250 });
		view.step(-1);
		expect(last()).toEqual({ page: 1, position: 100, isLinked: true, kept: null });
		expect(saves).toEqual([{ word: 100, source: "settle" }]);
		expect(view.api.currentWord()).toBe(100);
		expect(controller.kept().word).toBe(100);
	});

	it("C9e: a turn onto an unlinked page saves nothing and keeps that page beside the saved word", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		view.step(1);
		expect(last()).toEqual({ page: 3, position: 250, isLinked: false, kept: null });
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		expect(view.api.currentWord()).toBe(250);
		controller.relayout();
		expect(last()?.page).toBe(3);
		expect(saves).toEqual([]);
	});

	it("C9e: reopening with that page kept shows it again and writes nothing", () => {
		const { saves, last } = open({ word: 250, resumeAt: { page: 3, word: 250 } });
		expect(last()).toEqual({ page: 3, position: 250, isLinked: false, kept: null });
		expect(saves).toEqual([]);
	});

	it("C9e: a kept page from another saved word is dropped, and the saved word's page opens", () => {
		const { saves, last, local } = open({ word: 120, resumeAt: { page: 3, word: 250 } });
		expect(last()?.page).toBe(1);
		expect(local).toHaveBeenLastCalledWith(null);
		expect(saves).toEqual([]);
	});

	it("C9f: turning back onto a linked page saves again and drops the kept page", () => {
		const { view, saves, local } = open({ word: 250 });
		view.step(1);
		view.step(1);
		expect(local).toHaveBeenLastCalledWith(null);
		expect(saves).toEqual([{ word: 300, source: "settle" }]);
	});

	it("C9f: without a page map no page is linked and nothing is ever saved", () => {
		const { view, saves, last } = open({ word: 250, map: null });
		expect(last()).toEqual({ page: 0, position: 250, isLinked: false, kept: null });
		view.step(1);
		view.step(1);
		expect(saves).toEqual([]);
	});

	it("C9g: quick turns never read as a skim, so they never start browse", () => {
		const { controller, view, clock } = open({ word: 0 });
		for (let i = 0; i < 5; i++) {
			clock.advance(100);
			view.step(1);
		}
		expect(controller.browseAnchor()).toBeNull();
		expect(controller.kept().word).toBe(400);
	});

	it("C9g: a jump browses without saving, and Back returns to the saved word's page", () => {
		const { controller, view, saves, last } = open({ word: 250 });
		view.api.goToWord(420);
		expect(last()?.page).toBe(5);
		expect(controller.browseAnchor()?.word).toBe(250);
		controller.back();
		expect(last()).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		expect(saves).toEqual([]);
	});

	it("C9h: a jump to a page (contents, slider, go to page) browses without saving, and Back returns", () => {
		const { controller, view, saves, last } = open({ word: 250 });
		view.jumpTo(5);
		expect(last()).toMatchObject({ page: 5, position: 400, isLinked: true });
		expect(controller.browseAnchor()?.word).toBe(250);
		controller.back();
		expect(last()).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		expect(saves).toEqual([]);
	});

	it("C9h: a jump onto an unlinked page shows it as a turn there does: the place kept, saved nothing", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		view.jumpTo(3);
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(controller.browseAnchor()).toBeNull();
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		controller.readFromHere();
		expect(saves).toEqual([]);
		expect(controller.kept().word).toBe(250);
	});

	it("C9h: a jump onto an unlinked page while browsing leaves the browse, so Read here saves nothing", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		view.jumpTo(5);
		expect(controller.browseAnchor()?.word).toBe(250);
		view.jumpTo(3);
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(controller.browseAnchor()).toBeNull();
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		controller.readFromHere();
		expect(saves).toEqual([]);
		expect(controller.kept().word).toBe(250);
	});

	it("C9h: Read here after a jump saves the page jumped to, a jump to the current page does nothing", () => {
		const { controller, view, saves } = open({ word: 250 });
		view.jumpTo(2);
		expect(controller.browseAnchor()).toBeNull();
		view.jumpTo(4);
		controller.readFromHere();
		expect(saves.map((save) => save.word)).toEqual([300]);
		expect(controller.kept().word).toBe(300);
	});

	it("C9h: a jump past either end lands on the first or the last page", () => {
		const { view, last, saves } = open({ word: 250 });
		view.jumpTo(99);
		expect(last()?.page).toBe(5);
		view.jumpTo(-4);
		expect(last()?.page).toBe(0);
		expect(saves).toEqual([]);
	});

	it("C9h: without a page map a jump shows the page and nothing else", () => {
		const { controller, view, saves, last } = open({ word: 250, map: null });
		view.jumpTo(4);
		expect(last()?.page).toBe(4);
		expect(controller.browseAnchor()).toBeNull();
		expect(controller.kept().word).toBe(250);
		expect(saves).toEqual([]);
	});

	it("C9o: a contents jump to a chapter browses to the chapter's own word without saving; Read here saves it, Back returns", () => {
		const { controller, view, saves, last } = open({ word: 250 });
		view.api.goToWord(420);
		expect(last()).toMatchObject({ page: 5, position: 420, isLinked: true, kept: 420 });
		expect(controller.browseAnchor()?.word).toBe(250);
		expect(saves).toEqual([]);
		controller.back();
		expect(last()).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		view.api.goToWord(120);
		controller.readFromHere();
		expect(saves.map((save) => save.word)).toEqual([120]);
	});

	it("C9o: a chapter on no linked page shows that page as the unlinked jump does: no browse, nothing saved", () => {
		const map: PageMap = {
			starts: [null, 100, 200, null, 300, 400],
			status: ["unlinked", "lead", "lead", "unlinked", "lead", "lead"],
		};
		const { controller, view, saves, last, local } = open({ word: 250, map });
		view.api.goToWord(420);
		view.api.goToWord(40);
		expect(last()).toMatchObject({ page: 0, isLinked: false });
		expect(controller.browseAnchor()).toBeNull();
		expect(local).toHaveBeenLastCalledWith({ page: 0, word: 250 });
		controller.readFromHere();
		expect(saves).toEqual([]);
		expect(controller.kept().word).toBe(250);
	});
});
