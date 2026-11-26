import { afterEach, describe, expect, it } from "vitest";
import {
	dismissUnlinkedNote,
	isUnlinkedNoteDismissed,
	pageAnchorOf,
	readerViewOf,
	setPageAnchor,
	setReaderView,
} from "../reader-view";

afterEach(() => localStorage.clear());

describe("the reader view kept per book on this device", () => {
	it("is text until a book picks pages, and only that book", () => {
		expect(readerViewOf("a")).toBe("text");
		setReaderView("a", "pages");
		expect(readerViewOf("a")).toBe("pages");
		expect(readerViewOf("b")).toBe("text");
	});

	it("keeps an unlinked page's place and the note's dismissal beside the view", () => {
		setReaderView("a", "pages");
		setPageAnchor("a", { page: 3, word: 250 });
		dismissUnlinkedNote("a");
		expect(pageAnchorOf("a")).toEqual({ page: 3, word: 250 });
		expect(isUnlinkedNoteDismissed("a")).toBe(true);
		setPageAnchor("a", null);
		expect(pageAnchorOf("a")).toBeNull();
		expect(readerViewOf("a")).toBe("pages");
		expect(isUnlinkedNoteDismissed("a")).toBe(true);
	});

	it("reads a damaged entry as nothing kept", () => {
		localStorage.setItem("lesefluss:reader-view:a", "{not json");
		expect(readerViewOf("a")).toBe("text");
		localStorage.setItem(
			"lesefluss:reader-view:a",
			JSON.stringify({ view: "pages", anchor: { page: -1, word: "x" } }),
		);
		expect(readerViewOf("a")).toBe("pages");
		expect(pageAnchorOf("a")).toBeNull();
	});

	it("writes nothing when nothing changes", () => {
		setReaderView("a", "text");
		setPageAnchor("a", null);
		expect(localStorage.getItem("lesefluss:reader-view:a")).toBeNull();
	});
});
