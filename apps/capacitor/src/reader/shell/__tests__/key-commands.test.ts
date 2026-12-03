import { describe, expect, it, vi } from "vitest";
import { dispatchCommandKey } from "@/commands/dispatcher";
import { readerKeyCommandsFor } from "../key-commands";
import type { ReaderCommandsInput } from "../use-reader-commands";

function setup({ focused = false, rsvp = false, page = false, selecting = false } = {}) {
	const view = { step: vi.fn(), stepTowards: vi.fn(), hasFocus: () => focused };
	const rsvpHandle = {
		togglePlayPause: vi.fn(),
		forwardSentence: vi.fn(),
		backSentence: vi.fn(),
		stepWpm: vi.fn(),
	};
	const input = {
		view,
		playback: {
			rsvp: rsvp ? { handle: { current: rsvpHandle } } : null,
			enterRsvp: vi.fn(),
			exitRsvp: vi.fn(),
		},
		appearance: { paginationStyle: page ? "page" : "scroll" },
		isBlocked: false,
		isReady: true,
		isSelecting: selecting,
		clearSelection: vi.fn(),
	} as unknown as ReaderCommandsInput;
	const commands = readerKeyCommandsFor(input);
	const press = (key: string, init: KeyboardEventInit = {}) =>
		dispatchCommandKey(new KeyboardEvent("keydown", { key, cancelable: true, ...init }), commands);
	return { view, rsvpHandle, input, commands, press };
}

describe("the reader's keys", () => {
	it("pages and scrolls from anywhere but the book's view, which takes its own keys", () => {
		const scroll = setup();
		expect(scroll.press("ArrowDown")).toBe(true);
		expect(scroll.press("PageUp")).toBe(true);
		expect(scroll.view.step.mock.calls).toEqual([[1], [-1]]);

		const page = setup({ page: true });
		page.press("ArrowRight");
		page.press("PageDown");
		expect(page.view.stepTowards).toHaveBeenCalledWith(1);
		expect(page.view.step).toHaveBeenCalledWith(1);

		const focused = setup({ focused: true });
		expect(focused.press("ArrowDown")).toBe(false);
		expect(focused.view.step).not.toHaveBeenCalled();
	});

	it("in pages an arrow names a side, which a right-to-left book turns the other way; the page keys keep reading order (LESE-335)", () => {
		const { press, view } = setup({ page: true });
		press("ArrowLeft");
		press("ArrowRight");
		press("PageUp");
		press(" ");
		expect(view.stepTowards.mock.calls).toEqual([[-1], [1]]);
		expect(view.step.mock.calls).toEqual([[-1], [1]]);
	});

	it("in RSVP the sentence and speed keys reach RSVP, not the page", () => {
		const { press, rsvpHandle, view } = setup({ rsvp: true });
		press("ArrowRight", { ctrlKey: true });
		press("ArrowLeft", { ctrlKey: true });
		press("ArrowDown");
		expect(rsvpHandle.forwardSentence).toHaveBeenCalledTimes(1);
		expect(rsvpHandle.backSentence).toHaveBeenCalledTimes(1);
		expect(rsvpHandle.stepWpm).toHaveBeenCalledWith(-1);
		expect(view.step).not.toHaveBeenCalled();
	});

	it("Escape clears a selection first; the palette gets its own RSVP toggle, not this one", () => {
		const { press, input, commands } = setup({ selecting: true, rsvp: true });
		press("Escape");
		expect(input.clearSelection).toHaveBeenCalledTimes(1);
		expect(input.playback.exitRsvp).not.toHaveBeenCalled();
		expect(commands.some((command) => command.id === "reader.rsvp-toggle")).toBe(false);
	});
});
