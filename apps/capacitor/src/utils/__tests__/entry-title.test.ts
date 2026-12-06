import { describe, expect, it } from "vitest";
import { bookTitle, entryTitle } from "../entry-title";

describe("entryTitle (LESE-367)", () => {
	it("drops the order number a file name led with", () => {
		expect(entryTitle("001. Fantastic Four", 1)).toBe("Fantastic Four");
		expect(entryTitle("030 - Avengers", 7)).toBe("Avengers");
		expect(entryTitle("#12 Hulk", 4)).toBe("Hulk");
		expect(entryTitle("3: The Return", 3)).toBe("The Return");
		expect(entryTitle("05_Saga", 9)).toBe("Saga");
	});

	it("keeps the number when the cover shows none", () => {
		expect(entryTitle("001. Fantastic Four", null)).toBe("001. Fantastic Four");
	});

	it("keeps a number that is part of the title", () => {
		expect(entryTitle("2001: A Space Odyssey", 1)).toBe("2001: A Space Odyssey");
		expect(entryTitle("1984", 1)).toBe("1984");
		expect(entryTitle("7 Habits", 2)).toBe("7 Habits");
		expect(entryTitle("Saga 001", 1)).toBe("Saga 001");
	});
});

describe("bookTitle (LESE-370)", () => {
	it("drops a storage file's order number outside its collection", () => {
		expect(bookTitle({ title: "027. Loki (2004) (Digital) (TPB)", sourceConnectorId: "c1" })).toBe(
			"Loki (2004) (Digital) (TPB)",
		);
		expect(bookTitle({ title: "#12 Hulk", sourceConnectorId: "c1" })).toBe("Hulk");
	});

	it("keeps a number that needs a position to read as an order number", () => {
		expect(bookTitle({ title: "3: The Return", sourceConnectorId: "c1" })).toBe("3: The Return");
		expect(bookTitle({ title: "2001: A Space Odyssey", sourceConnectorId: "c1" })).toBe(
			"2001: A Space Odyssey",
		);
	});

	it("leaves books that did not come from storage as stored", () => {
		expect(bookTitle({ title: "027. Loki", sourceConnectorId: null })).toBe("027. Loki");
		expect(bookTitle({ title: "027. Loki" })).toBe("027. Loki");
	});
});
