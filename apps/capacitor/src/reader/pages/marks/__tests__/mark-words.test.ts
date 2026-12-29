import { describe, expect, it } from "vitest";
import { countMarks, nounOf } from "../mark-words";

describe("what a mark is called (LESE-439.4 ac-2)", () => {
	it("a typed one is a note, any drawn one a drawing", () => {
		expect(nounOf({ kind: "text" })).toBe("note");
		for (const kind of ["pen", "highlighter", "arrow", "rect"] as const)
			expect(nounOf({ kind })).toBe("drawing");
	});

	it("counts both, naming only what is there", () => {
		const of = (drawings: number, notes: number) =>
			countMarks([
				...Array.from({ length: drawings }, () => ({ kind: "pen" }) as const),
				...Array.from({ length: notes }, () => ({ kind: "text" }) as const),
			]);
		expect(of(2, 1)).toBe("2 drawings, 1 note");
		expect(of(1, 0)).toBe("1 drawing");
		expect(of(0, 2)).toBe("2 notes");
	});
});
