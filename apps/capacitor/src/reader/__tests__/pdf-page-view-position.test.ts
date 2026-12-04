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
		skipped() {},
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
	const view = attachPagesView(controller, linkedPages(6, map, 500), {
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
		attachPagesView(controller, linkedPages(6, MAP, 500), { onShow: () => {} }).detach();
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

	it("C9h: a jump onto an unlinked page browses with the saved word kept: Back returns, nothing is saved", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		local.mockClear();
		view.jumpTo(3);
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(controller.browseAnchor()?.word).toBe(250);
		expect(controller.kept().word).toBe(250);
		expect(local, "nothing is kept on the device while browsing").not.toHaveBeenCalled();
		controller.relayout();
		expect(last()?.page, "a relayout keeps the page jumped to").toBe(3);
		controller.back();
		expect(last()).toEqual({ page: 2, position: 250, isLinked: true, kept: 250 });
		expect(controller.browseAnchor()).toBeNull();
		expect(saves).toEqual([]);
	});

	it("C9h: Read here on an unlinked page jumped to saves nothing and keeps that page beside the saved word", () => {
		const { controller, view, saves, local } = open({ word: 250 });
		view.jumpTo(3);
		controller.readFromHere();
		expect(controller.browseAnchor()).toBeNull();
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		expect(saves).toEqual([]);
		expect(controller.kept().word).toBe(250);
	});

	it("C9h: a jump onto an unlinked page while browsing keeps the browse on the saved word, so Read here saves nothing", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		view.jumpTo(5);
		expect(controller.browseAnchor()?.word).toBe(250);
		view.jumpTo(3);
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(controller.browseAnchor()?.word).toBe(250);
		expect(controller.kept().word, "the browsed page 5 word is gone").toBe(250);
		controller.readFromHere();
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		expect(saves).toEqual([]);
		expect(controller.kept().word).toBe(250);
	});

	it("C9h: a jump away from an unlinked page the reader is on comes back to that page on Back", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		view.step(1);
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		view.jumpTo(0);
		expect(last()?.page).toBe(0);
		controller.back();
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		view.jumpTo(5);
		expect(
			local,
			"a jump onto a linked page keeps the kept page, so a kill mid-browse reopens there",
		).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		controller.back();
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		expect(saves).toEqual([]);
		view.jumpTo(5);
		controller.readFromHere();
		expect(local, "reading on a linked page drops the kept page").toHaveBeenLastCalledWith(null);
		expect(saves.map((save) => save.word)).toEqual([400]);
	});

	it("C9h: with the voice holding the position, a jump onto an unlinked page turns there beside the saved word", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		controller.voice(() => {});
		view.jumpTo(3);
		expect(last()).toMatchObject({ page: 3, isLinked: false });
		expect(controller.browseAnchor()).toBeNull();
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 250 });
		expect(saves).toEqual([]);
	});

	it("C9h: a device's position adopted while an unlinked jump browses moves the kept word, so Read here saves no older word", () => {
		const { controller, view, saves, last, local } = open({ word: 250 });
		view.jumpTo(3);
		controller.adopt(420);
		expect(last()?.page, "the view stays on the page jumped to").toBe(3);
		controller.readFromHere();
		expect(saves).toEqual([{ word: 420, source: "adopted" }]);
		expect(controller.kept().word).toBe(420);
		expect(local).toHaveBeenLastCalledWith({ page: 3, word: 420 });
	});

	it("C9h: turning on from an unlinked page jumped to keeps no page on the device until Read here", () => {
		const map: PageMap = {
			starts: [0, 100, 200, null, null, 400],
			status: ["lead", "lead", "lead", "unlinked", "unlinked", "lead"],
		};
		const { controller, view, saves, last, local } = open({ word: 250, map });
		local.mockClear();
		view.jumpTo(3);
		view.step(1);
		expect(last()).toMatchObject({ page: 4, isLinked: false });
		expect(local, "a page only browsed to is not kept").not.toHaveBeenCalled();
		controller.readFromHere();
		expect(local).toHaveBeenLastCalledWith({ page: 4, word: 250 });
		expect(saves).toEqual([]);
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

	it("C9h: without a page map a jump shows the page with the way back and saves nothing", () => {
		const { controller, view, saves, last } = open({ word: 250, map: null });
		view.jumpTo(4);
		expect(last()?.page).toBe(4);
		expect(controller.browseAnchor()?.word).toBe(250);
		expect(controller.kept().word).toBe(250);
		controller.back();
		expect(last()?.page).toBe(0);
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

	it("C9o: a chapter on no linked page is the unlinked jump: it browses with the saved word kept, nothing saved", () => {
		const map: PageMap = {
			starts: [null, 100, 200, null, 300, 400],
			status: ["unlinked", "lead", "lead", "unlinked", "lead", "lead"],
		};
		const { controller, view, saves, last, local } = open({ word: 250, map });
		view.api.goToWord(420);
		view.api.goToWord(40);
		expect(last()).toMatchObject({ page: 0, isLinked: false });
		expect(controller.browseAnchor()?.word).toBe(250);
		controller.readFromHere();
		expect(local).toHaveBeenLastCalledWith({ page: 0, word: 250 });
		expect(saves).toEqual([]);
		expect(controller.kept().word).toBe(250);
	});
});
