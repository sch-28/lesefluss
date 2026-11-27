import { afterEach, describe, expect, it } from "vitest";
import { pageFitOf } from "../page-fit";
import { pageLayoutOf, setPageLayout } from "../page-layout";

afterEach(() => localStorage.clear());

describe("the page layout kept per book on this device", () => {
	it("shows single pages until a book picks Scroll, and only that book, beside its own fit", () => {
		expect(pageLayoutOf("a")).toBe("single");
		setPageLayout("a", "scroll");
		expect(pageLayoutOf("a")).toBe("scroll");
		expect(pageLayoutOf("b")).toBe("single");
		expect(pageFitOf("a")).toBe("page");
		setPageLayout("a", "single");
		expect(localStorage.getItem("lesefluss:page-layout:a")).toBeNull();
	});

	it("reads an unknown stored value as the default", () => {
		localStorage.setItem("lesefluss:page-layout:a", "spread");
		expect(pageLayoutOf("a")).toBe("single");
	});
});
