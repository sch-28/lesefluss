import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STEP_TOAST, toastNotices } from "../mark-notices";

const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() }));
vi.mock("@/components/toast", () => ({ toast: toasts }));

type Shown = [string, { id?: string; action?: { label: string; onClick: () => void } }];
const errors = () => toasts.error.mock.calls as unknown as Shown[];
const warnings = () => toasts.warning.mock.calls as unknown as Shown[];

beforeEach(() => {
	vi.useFakeTimers();
	for (const mock of Object.values(toasts)) mock.mockClear();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("what the reader is told of a drawing (LESE-439.3)", () => {
	it("makes every change that failed while the message shows again, on one tap", () => {
		const notices = toastNotices();
		const [first, second] = [vi.fn(), vi.fn()];
		notices.unsaved("drawing", first);
		notices.unsaved("note", second);
		expect(errors().map(([text]) => text)).toEqual([
			"Couldn't save your drawing.",
			"Couldn't save your last changes.",
		]);
		expect(errors()[0][1].id, "one message, not two").toBe(errors()[1][1].id);
		errors()[1][1].action?.onClick();
		expect([first, second].map((again) => again.mock.calls.length)).toEqual([1, 1]);

		notices.unsaved("note", second);
		expect(errors()[2][0]).toBe("Couldn't save your note.");
		expect(errors()[2][1].id, "the tapped one is still on its way out").not.toBe(errors()[1][1].id);
	});

	it("forgets a change whose message is gone, and offers no retry for an undo", () => {
		const notices = toastNotices();
		const old = vi.fn();
		notices.unsaved("drawing", old);
		vi.advanceTimersByTime(16_000);
		notices.unsaved("step", null);
		expect(errors()[1][0]).toBe("Couldn't undo or redo that.");
		expect(errors()[1][1].action).toBeUndefined();
	});

	it("names no single change when an undo fails while an earlier change still waits", () => {
		const notices = toastNotices();
		const again = vi.fn();
		notices.unsaved("drawing", again);
		notices.unsaved("step", null);
		expect(errors()[1][0]).toBe("Couldn't save your last changes.");
		errors()[1][1].action?.onClick();
		expect(again).toHaveBeenCalledOnce();
	});

	it("takes back what an undo or redo said when it is not saved, and only then (LESE-441)", () => {
		const notices = toastNotices();
		notices.unsaved("drawing", () => {});
		expect(toasts.dismiss).not.toHaveBeenCalled();
		notices.unsaved("step", null);
		expect(toasts.dismiss).toHaveBeenCalledExactlyOnceWith(STEP_TOAST);
	});

	it("takes back what an undo or redo said when the drawing is gone elsewhere (LESE-441)", () => {
		toastNotices().gone("drawing", () => {});
		expect(toasts.dismiss).toHaveBeenCalledExactlyOnceWith(STEP_TOAST);
	});

	it("offers to add a drawing deleted elsewhere back, and to read drawings again", () => {
		const notices = toastNotices();
		const [addBack, again] = [vi.fn(), vi.fn()];
		notices.gone("note", addBack);
		expect(warnings()[0][0]).toBe("This note was deleted on another device.");
		expect(warnings()[0][1].action?.label).toBe("Add it back");
		warnings()[0][1].action?.onClick();
		expect(addBack).toHaveBeenCalledOnce();

		notices.unread(again);
		expect(errors()[0][0]).toBe("Couldn't load this book's drawings.");
		expect(errors()[0][1].action?.label).toBe("Try again");
		errors()[0][1].action?.onClick();
		expect(again).toHaveBeenCalledOnce();
	});

	it("still takes the unread message away after a failed change was tried again", () => {
		const notices = toastNotices();
		notices.unread(() => {});
		notices.unsaved("drawing", () => {});
		errors()[1][1].action?.onClick();
		notices.unreadOver();
		expect(toasts.dismiss).toHaveBeenCalledExactlyOnceWith(errors()[0][1].id);
	});

	it("takes the message about unread drawings away once they are read, and only then", () => {
		const notices = toastNotices();
		notices.unreadOver();
		expect(toasts.dismiss).not.toHaveBeenCalled();
		notices.unread(() => {});
		notices.unreadOver();
		expect(toasts.dismiss).toHaveBeenCalledExactlyOnceWith(errors()[0][1].id);
	});
});
