import { describe, expect, it } from "vitest";
import { noteBoxStyle } from "../note-box-style";

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };
const CROP = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
const note = (x: number, y: number) => ({ geom: { x, y, w: 2500 }, width: "thin" }) as const;

describe("a note's place on its page (LESE-432.4)", () => {
	it("ends at the shown part's right and bottom edge where margins are cropped", () => {
		const style = noteBoxStyle(note(7000, 7000), 0, CROP);
		expect(style.left).toContain("calc(75% - 25cqw)");
		expect(style.top).toContain("calc(75% - ");
	});

	it("ends at the page's edge without a crop, and stays hidden when it starts in the margin", () => {
		expect(noteBoxStyle(note(7000, 7000), 0, WHOLE).left).toContain("calc(100% - 25cqw)");
		expect(noteBoxStyle(note(9000, 5000), 0, CROP).left).toContain("calc(100% - 25cqw)");
	});
});
