import { afterEach, describe, expect, it } from "vitest";
import { pageFitOf } from "../page-fit";
import { pageLayoutFor, pageLayoutOf, setPageLayout } from "../page-layout";

afterEach(() => localStorage.clear());

describe("the page layout kept per book on this device", () => {
	it("shows single pages until a book picks Scroll, and only that book, beside its own fit", () => {
		expect(pageLayoutOf("a")).toBe("single");
		setPageLayout("a", "scroll");
		expect(pageLayoutOf("a")).toBe("scroll");
		expect(pageLayoutOf("b")).toBe("single");
		expect(pageFitOf("a")).toBe("page");
	});

	it("follows the text reading layout until the book picks its own, and keeps a pick of the default", () => {
		expect(pageLayoutFor("scroll")).toBe("scroll");
		expect(pageLayoutFor("page")).toBe("single");
		expect(pageLayoutOf("a", pageLayoutFor("scroll"))).toBe("scroll");
		setPageLayout("a", "single");
		expect(pageLayoutOf("a", pageLayoutFor("scroll"))).toBe("single");
		setPageLayout("b", "scroll");
		expect(pageLayoutOf("b", pageLayoutFor("page"))).toBe("scroll");
	});

	it("reads an unknown stored value as the default", () => {
		localStorage.setItem("lesefluss:page-layout:a", "spread");
		expect(pageLayoutOf("a")).toBe("single");
	});
});
