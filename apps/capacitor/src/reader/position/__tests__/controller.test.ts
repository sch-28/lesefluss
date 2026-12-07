// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { AIM_SETTLE_MS, createPositionController } from "../controller";
import { fakeView, settleLeftovers, testWriter, tick } from "./fakes";

afterEach(settleLeftovers);

const setup = (word = 100) => {
	const { writer, writes } = testWriter({ persistedWord: word });
	const controller = createPositionController({ word, wordCount: 1000, writer });
	const { view, state } = fakeView();
	const listener = vi.fn();
	controller.subscribe(listener);
	controller.attach(view);
	return { controller, writes, view, state, listener };
};

const userScroll = (c: ReturnType<typeof setup>, toTop: number) => {
	c.controller.wheel();
	c.state.scrollTop = toTop;
	c.controller.scroll();
	c.controller.scrollEnd(toTop);
};

describe("position controller: relayout (ac-1)", () => {
	it("shows the kept word on attach without saving", () => {
		const { state, writes } = setup();
		expect(state.scrollTop).toBe(2000);
		expect(writes.calls).toHaveLength(0);
	});

	it("re-seeks the kept word after a relayout without input, and saves nothing", () => {
		const c = setup();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(3000);
		c.controller.scroll();
		c.controller.scrollEnd(3000);
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
		expect(c.listener).not.toHaveBeenCalled();
	});

	it("keeps the line's pixel offset, not only the word", () => {
		const c = setup();
		userScroll(c, 2010);
		expect(c.controller.kept()).toEqual({ word: 101, offsetPx: 10 });
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.view.offsetOf(101)).toBe(10);
	});

	it("does not scroll when the relayout left the kept word where it was", () => {
		const c = setup();
		const seeks = c.state.seeks;
		c.controller.relayout();
		expect(c.state.seeks).toBe(seeks);
	});

	it("never re-aims under a finger; the deferred re-aim runs after a tap that moved nothing", () => {
		const c = setup();
		c.controller.press();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(2000);
		c.controller.release();
		expect(c.state.scrollTop).toBe(3000);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("never re-aims during a fling; the user's own stop decides the word", () => {
		const c = setup();
		c.controller.press();
		c.state.scrollTop = 2100;
		c.controller.scroll();
		c.controller.release();
		c.state.lineHeight = 30;
		c.controller.relayout();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		expect(c.state.scrollTop).toBe(2400);
		c.controller.scrollEnd(2400);
		expect(c.controller.word()).toBe(80);
		expect(c.writes.words()).toEqual([80]);
	});

	it("a wheel scroll whose relayout came before its first scroll event is still saved (must-fix 2)", () => {
		const c = setup();
		c.controller.wheel();
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.state.scrollTop).toBe(3000);
		c.controller.scroll();
		c.controller.scrollEnd(3000);
		c.state.scrollTop = 3300;
		c.controller.scroll();
		c.controller.scrollEnd(3300);
		expect(c.controller.word()).toBe(110);
		expect(c.writes.words()).toEqual([110]);
	});

	it("a key scroll merged with the relayout's re-aim into one scroll end is still saved (must-fix 2)", () => {
		const c = setup();
		c.controller.key();
		c.state.lineHeight = 30;
		c.controller.relayout();
		c.state.scrollTop = 3600;
		c.controller.scroll();
		c.controller.scrollEnd(3600);
		expect(c.writes.words()).toEqual([120]);
	});

	it("ignores a detach from an earlier mount", () => {
		const c = setup();
		const second = fakeView();
		const detachFirst = c.controller.attach(fakeView().view);
		c.controller.attach(second.view);
		detachFirst();
		second.state.lineHeight = 40;
		c.controller.relayout();
		expect(second.state.scrollTop).toBe(4000);
	});
});

describe("position controller: navigation", () => {
	it("saves the word a user scroll settles on", () => {
		const c = setup();
		userScroll(c, 2400);
		expect(c.writes.words()).toEqual([120]);
		expect(c.listener).toHaveBeenCalledWith(120, "settle");
	});

	it("a jump saves and shows its word; its own scroll end saves nothing more", () => {
		const c = setup();
		c.controller.navigate(500, "jump");
		expect(c.state.scrollTop).toBe(10_000);
		c.controller.scroll();
		c.controller.scrollEnd(10_000);
		expect(c.writes.words()).toEqual([500]);
	});

	it("a word tap during a wheel scroll keeps the tapped word when that scroll's end comes late", () => {
		const c = setup();
		c.controller.wheel();
		c.state.scrollTop = 2400;
		c.controller.scroll();
		c.controller.tapWord(130);
		c.controller.scrollEnd(2400);
		expect(c.writes.words()).toEqual([130]);
		expect(c.controller.word()).toBe(130);
	});

	it("clamps a jump past the end to the last word", () => {
		const c = setup();
		c.controller.navigate(5000, "jump");
		expect(c.controller.word()).toBe(999);
	});

	it("a user scroll after a jump whose scroll end never came still saves (ac-3)", async () => {
		const c = setup();
		c.controller.navigate(500, "jump");
		userScroll(c, 10_200);
		expect(c.listener).toHaveBeenLastCalledWith(510, "settle");
		c.writes.calls[0].settle({ kind: "written" });
		await tick();
		expect(c.writes.words()).toEqual([500, 510]);
	});

	it("a page turn saves the new page's first word", () => {
		const c = setup();
		c.state.scrollTop = 2600;
		c.controller.turn();
		expect(c.listener).toHaveBeenCalledWith(130, "settle");
		expect(c.writes.words()).toEqual([130]);
	});

	it("a turn that lands on the kept word saves nothing", () => {
		const c = setup();
		c.controller.turn();
		expect(c.writes.calls).toHaveLength(0);
	});
});

describe("position controller: foreign scrolls (part 2 §7.3)", () => {
	/** The attach's own seek came to rest, then a scroll nobody on the reader's side made ends at `top`. */
	const foreign = (c: Pick<ReturnType<typeof setup>, "controller" | "state">, top: number) => {
		c.controller.rested();
		c.state.scrollTop = top;
		c.controller.scroll();
		c.controller.scrollEnd(top);
	};

	it("I18: half a screen or more from the kept word saves the word it rests on as a foreign scroll", () => {
		const c = setup();
		foreign(c, 2000 + 400);
		expect(c.controller.word()).toBe(120);
		expect(c.listener).toHaveBeenCalledWith(120, "foreign-scroll");
		expect(c.writes.words()).toEqual([120]);
	});

	it("I18b: under half a screen keeps the word and saves nothing, and a relayout keeps the spot it moved to", () => {
		const c = setup();
		foreign(c, 2000 + 380);
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
		c.state.lineHeight = 30;
		c.controller.relayout();
		expect(c.view.sample(), "the relayout aims at the spot the scroll moved to").toEqual({
			word: 119,
			offsetPx: 0,
		});
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
		c.controller.rested();
		userScroll(c, 119 * 30 + 60);
		expect(c.writes.words(), "the next user scroll saves from where the view is").toEqual([121]);
	});

	it("I18b: near scrolls with a relayout between them still add up to a far one (LESE-324)", () => {
		let t = 0;
		const { writer } = testWriter({ persistedWord: 100 });
		const controller = createPositionController({
			word: 100,
			wordCount: 1000,
			writer,
			now: () => t,
		});
		const { view, state } = fakeView();
		const listener = vi.fn();
		controller.subscribe(listener);
		controller.attach(view);
		foreign({ controller, state }, 2000 + 300);
		state.lineHeight = 30;
		controller.relayout();
		t += AIM_SETTLE_MS + 1;
		expect(view.offsetOf(100), "the relayout re-shows the spot the scroll moved to").toBe(-450);
		foreign({ controller, state }, state.scrollTop + 200);
		expect(listener.mock.calls.at(-1)?.[1]).toBe("foreign-scroll");
	});

	it("I18: an end while the reader's own scroll is still on its way is not foreign", () => {
		const c = setup();
		c.state.scrollTop = 2600;
		c.controller.scroll();
		c.controller.scrollEnd(2600);
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
	});

	it("I18: an end within AIM_SETTLE_MS of a relayout is the layout settling, never foreign", () => {
		let t = 0;
		const { writer, writes } = testWriter({ persistedWord: 100 });
		const controller = createPositionController({
			word: 100,
			wordCount: 1000,
			writer,
			now: () => t,
		});
		const { view, state } = fakeView();
		controller.attach(view);
		controller.rested();
		controller.relayout();
		t += AIM_SETTLE_MS - 1;
		state.scrollTop = 2600;
		controller.scrollEnd(2600);
		expect(controller.word()).toBe(100);
		t += 2;
		state.scrollTop = 2700;
		controller.scrollEnd(2700);
		expect(writes.words()).toEqual([135]);
	});

	describe("I18d: after the keyboard and a relayout put the tapped word at the top (LESE-324)", () => {
		/** As scroll-layout's offsetInView: an offset that would hide the word in a shorter view goes to the top. */
		const keyboardBook = () => {
			let t = 0;
			const { writer, writes } = testWriter({ persistedWord: 100 });
			const controller = createPositionController({
				word: 100,
				wordCount: 1000,
				writer,
				now: () => t,
			});
			const base = fakeView();
			const { state } = base;
			const view = {
				...base.view,
				seek(kept: { word: number; offsetPx: number }) {
					const fits =
						kept.offsetPx > -state.lineHeight && kept.offsetPx + state.lineHeight <= state.height;
					return base.view.seek({ ...kept, offsetPx: fits ? kept.offsetPx : 0 });
				},
			};
			const listener = vi.fn();
			controller.subscribe(listener);
			controller.attach(view);
			const c = { controller, writes, view, state, listener };
			const relayoutAndRest = () => {
				controller.relayout();
				controller.rested();
				t += AIM_SETTLE_MS + 1;
			};
			controller.tapWord(126);
			expect(controller.kept()).toEqual({ word: 126, offsetPx: 520 });
			state.height = 500;
			relayoutAndRest();
			return { c, relayoutAndRest };
		};
		const seekToTop = (book: ReturnType<typeof keyboardBook>) => {
			book.c.state.lineHeight = 30;
			book.relayoutAndRest();
			expect(book.c.view.offsetOf(126), "the kept offset no longer fits").toBe(0);
		};

		it("I18d: a 3 px foreign scroll after that seek saves nothing", () => {
			const book = keyboardBook();
			seekToTop(book);
			foreign(book.c, book.c.state.scrollTop + 3);
			expect(book.c.controller.word()).toBe(126);
			expect(book.c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("I18d: with the keyboard open and no seek, a 3 px foreign scroll still saves nothing", () => {
			const book = keyboardBook();
			expect(book.c.view.offsetOf(126), "covered at its kept offset").toBe(520);
			foreign(book.c, book.c.state.scrollTop + 3);
			expect(book.c.controller.word()).toBe(126);
			expect(book.c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("I18d: closing the keyboard after that seek shows the word at its kept offset again", () => {
			const book = keyboardBook();
			seekToTop(book);
			book.c.state.height = 800;
			book.relayoutAndRest();
			expect(book.c.view.offsetOf(126)).toBe(520);
			expect(book.c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("I18d: a far foreign scroll after that seek still saves where it rests", () => {
			const book = keyboardBook();
			seekToTop(book);
			foreign(book.c, book.c.state.scrollTop + 300);
			expect(book.c.listener.mock.calls).toEqual([
				[126, "word-tap"],
				[136, "foreign-scroll"],
			]);
		});

		it("N24d: a 2 px user scroll after that seek saves nothing (LESE-325)", () => {
			const book = keyboardBook();
			seekToTop(book);
			userScroll(book.c, book.c.state.scrollTop + 2);
			expect(book.c.controller.word()).toBe(126);
			expect(book.c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("N24d: a 2 px user scroll up after that seek keeps the tapped offset, so closing the keyboard shows the word where it was tapped", () => {
			const book = keyboardBook();
			seekToTop(book);
			userScroll(book.c, book.c.state.scrollTop - 2);
			expect(book.c.controller.kept()).toEqual({ word: 126, offsetPx: 520 });
			book.c.state.height = 800;
			book.relayoutAndRest();
			expect(book.c.view.offsetOf(126)).toBe(520);
			expect(book.c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("N24d: with the keyboard open and no seek, a 2 px user scroll still saves nothing", () => {
			const book = keyboardBook();
			expect(book.c.view.offsetOf(126), "covered at its kept offset").toBe(520);
			userScroll(book.c, book.c.state.scrollTop + 2);
			expect(book.c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("N24d: a user scroll of a line after that seek still saves where it rests", () => {
			const book = keyboardBook();
			seekToTop(book);
			userScroll(book.c, book.c.state.scrollTop + 30);
			expect(book.c.listener.mock.calls).toEqual([
				[126, "word-tap"],
				[127, "settle"],
			]);
		});
	});

	describe("I18e: a near foreign scroll, then a relayout that rewraps the kept word away from the spot it shows (LESE-325)", () => {
		const rewrapBook = () => {
			let t = 0;
			const { writer, writes } = testWriter({ persistedWord: 100 });
			const controller = createPositionController({
				word: 100,
				wordCount: 1000,
				writer,
				now: () => t,
			});
			const { view, state } = fakeView();
			const listener = vi.fn();
			controller.subscribe(listener);
			controller.attach(view);
			controller.tapWord(126);
			expect(controller.kept()).toEqual({ word: 126, offsetPx: 520 });
			foreign({ controller, state }, state.scrollTop + 3);
			state.lineHeight = 40;
			controller.relayout();
			t += AIM_SETTLE_MS + 1;
			expect(view.offsetOf(101), "the relayout re-shows the spot the scroll moved to").toBe(17);
			expect(view.offsetOf(126), "the rewrap moved the kept word half a screen away").toBe(1017);
			return { controller, writes, view, state, listener };
		};

		it("I18e: a 3 px foreign scroll after that relayout saves nothing", () => {
			const c = rewrapBook();
			foreign(c, c.state.scrollTop + 3);
			expect(c.controller.word()).toBe(126);
			expect(c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("I18e: two more 3 px foreign scrolls after that relayout still save nothing", () => {
			const c = rewrapBook();
			foreign(c, c.state.scrollTop + 3);
			foreign(c, c.state.scrollTop + 3);
			expect(c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});

		it("I18e: near foreign scrolls after that relayout still add up to a far one", () => {
			const c = rewrapBook();
			foreign(c, c.state.scrollTop + 200);
			expect(c.listener.mock.calls).toEqual([[126, "word-tap"]]);
			foreign(c, c.state.scrollTop + 200);
			expect(c.listener.mock.calls.at(-1)?.[1]).toBe("foreign-scroll");
		});

		it("I18e: a far foreign scroll after that relayout still saves where it rests", () => {
			const c = rewrapBook();
			foreign(c, c.state.scrollTop + 400);
			expect(c.listener.mock.calls.at(-1)).toEqual([111, "foreign-scroll"]);
		});

		it("N24d: a user scroll under MOVE_PX after a relayout re-showed the foreign spot saves nothing", () => {
			const c = rewrapBook();
			c.controller.rested();
			userScroll(c, c.state.scrollTop + 2);
			expect(c.listener.mock.calls).toEqual([[126, "word-tap"]]);
		});
	});

	describe("I18d: at the end of the book, where a jump's seek leaves the word low in the view", () => {
		const endBook = () => {
			let t = 0;
			const { writer, writes } = testWriter({ persistedWord: 100 });
			const controller = createPositionController({
				word: 100,
				wordCount: 1000,
				writer,
				now: () => t,
			});
			const { view: base, state } = fakeView();
			const maxTop = () => 1000 * state.lineHeight - state.height;
			const view = {
				...base,
				seek(kept: { word: number; offsetPx: number }) {
					const target = Math.min(maxTop(), kept.word * state.lineHeight - kept.offsetPx);
					if (target === state.scrollTop) return null;
					state.scrollTop = target;
					return target;
				},
				atEnd: () => state.scrollTop >= maxTop(),
			};
			const listener = vi.fn();
			controller.subscribe(listener);
			controller.attach(view);
			controller.navigate(990, "jump");
			expect(view.offsetOf(990)).toBe(600);
			const wait = () => {
				t += AIM_SETTLE_MS + 1;
			};
			return { controller, writes, view, state, listener, maxTop, wait };
		};

		it("I18d: a 3 px foreign scroll saves nothing", () => {
			const c = endBook();
			foreign(c, c.maxTop() - 3);
			expect(c.controller.word()).toBe(990);
			expect(c.listener.mock.calls).toEqual([[990, "jump"]]);
		});

		it("I18d: two 3 px foreign scrolls save nothing", () => {
			const c = endBook();
			foreign(c, c.maxTop() - 3);
			foreign(c, c.maxTop() - 6);
			expect(c.listener.mock.calls).toEqual([[990, "jump"]]);
		});

		it("N24d: a 2 px user scroll saves nothing (LESE-325)", () => {
			const c = endBook();
			c.controller.rested();
			userScroll(c, c.maxTop() - 2);
			expect(c.listener.mock.calls).toEqual([[990, "jump"]]);
		});

		it("N24d: a 2 px user scroll after a jump to a word the end already shows low saves nothing (LESE-325)", () => {
			const c = endBook();
			c.controller.navigate(995, "jump");
			expect(c.view.offsetOf(995), "the view does not move").toBe(700);
			c.controller.rested();
			userScroll(c, c.maxTop() - 2);
			expect(c.listener.mock.calls).toEqual([
				[990, "jump"],
				[995, "jump"],
			]);
		});

		const reshownLow = () => {
			const c = endBook();
			foreign(c, c.maxTop() - 3);
			c.state.lineHeight = 10;
			c.controller.relayout();
			c.wait();
			expect(c.state.scrollTop, "the end clamps the shown spot's seek").toBe(c.maxTop());
			return c;
		};

		it("I18e: a 3 px foreign scroll after a relayout whose seek of the shown spot the end clamped saves nothing (LESE-325)", () => {
			const c = reshownLow();
			foreign(c, c.state.scrollTop - 3);
			expect(c.listener.mock.calls).toEqual([[990, "jump"]]);
		});

		it("N24d: a 2 px user scroll after a relayout whose seek of the shown spot the end clamped saves nothing (LESE-325)", () => {
			const c = reshownLow();
			c.controller.rested();
			userScroll(c, c.state.scrollTop - 2);
			expect(c.listener.mock.calls).toEqual([[990, "jump"]]);
		});
	});

	describe("N24d: a jump whose seek leaves the word below its kept offset (strip inset, chapter opening above)", () => {
		const INSET = 48;
		const lowSeekBook = (opening?: true) => {
			const c = setup();
			const seek = c.view.seek;
			c.view.seek = (kept) => {
				const below = kept.opening ? INSET * 2 : INSET;
				return seek({ ...kept, offsetPx: kept.offsetPx + below });
			};
			// A chapter jump keeps the opening flag; the public type hides navigate's inner arguments.
			const navigate = c.controller.navigate as (
				word: number,
				source: "jump",
				offsetPx?: number,
				opening?: true,
			) => void;
			navigate(500, "jump", undefined, opening);
			expect(c.view.offsetOf(500)).toBe(opening ? INSET * 2 : INSET);
			c.controller.rested();
			return c;
		};

		it("N24d: a 2 px user scroll after a jump under the strip inset saves nothing (LESE-325)", () => {
			const c = lowSeekBook();
			userScroll(c, c.state.scrollTop + 2);
			expect(c.controller.kept()).toEqual({ word: 500, offsetPx: 0 });
			expect(c.listener.mock.calls).toEqual([[500, "jump"]]);
		});

		it("N24d: a user scroll of nearly the inset's size after that jump keeps where the word rests (LESE-325)", () => {
			const c = lowSeekBook();
			expect(c.controller.kept()).toEqual({ word: 500, offsetPx: 0 });
			userScroll(c, c.state.scrollTop + INSET - 2);
			expect(c.view.offsetOf(500)).toBe(2);
			expect(c.controller.kept()).toEqual({ word: 500, offsetPx: 2 });
		});

		it("N24d: a 2 px user scroll after a jump to a chapter opening shown above the word saves nothing (LESE-325)", () => {
			const c = lowSeekBook(true);
			userScroll(c, c.state.scrollTop + 2);
			expect(c.controller.kept()).toEqual({ word: 500, offsetPx: 0, opening: true });
			expect(c.listener.mock.calls).toEqual([[500, "jump"]]);
		});
	});

	it("I18: under RSVP a foreign scroll moves nothing", () => {
		const c = setup();
		c.controller.rsvp();
		foreign(c, 3000);
		expect(c.controller.word()).toBe(100);
		expect(c.writes.calls).toHaveLength(0);
	});
});

describe("position controller: a chapter's opening (LESE-271)", () => {
	it("a jump asks the view to show the chapter's opening; read-aloud following the spoken word does not", () => {
		const c = setup();
		const seek = vi.spyOn(c.view, "seek");
		c.controller.jump(500);
		expect(seek).toHaveBeenLastCalledWith({ word: 500, offsetPx: 0, opening: true });
		c.controller.readFromHere();
		const voice = c.controller.voice(() => {});
		voice.spoken(600);
		expect(seek).toHaveBeenLastCalledWith({ word: 600, offsetPx: 0 });
		voice.stop();
	});
});
