import { describe, expect, it } from "vitest";
import { entryTitle } from "../entry-title";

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
