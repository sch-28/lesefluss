import { afterEach, describe, expect, it } from "vitest";
import { pageFitOf, setPageFit } from "../page-fit";

afterEach(() => localStorage.clear());

describe("the page fit kept per book on this device", () => {
	it("fits the whole page until a book picks Fit width, and only that book", () => {
		expect(pageFitOf("a")).toBe("page");
		setPageFit("a", "width");
		expect(pageFitOf("a")).toBe("width");
		expect(pageFitOf("b")).toBe("page");
		setPageFit("a", "page");
		expect(pageFitOf("a")).toBe("page");
		expect(localStorage.getItem("lesefluss:page-fit:a")).toBeNull();
	});

	it("keeps Height and Original for the book", () => {
		for (const fit of ["height", "original"] as const) {
			setPageFit("a", fit);
			expect(pageFitOf("a")).toBe(fit);
		}
		expect(pageFitOf("b")).toBe("page");
	});

	it("reads an unknown stored value as the default", () => {
		localStorage.setItem("lesefluss:page-fit:a", "banana");
		expect(pageFitOf("a")).toBe("page");
	});
});
