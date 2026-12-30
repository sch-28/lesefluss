// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const dir = join(import.meta.dirname, "..");
const modules = readdirSync(dir).filter((f) => f.endsWith(".ts"));
const source = (file: string) => readFileSync(join(dir, file), "utf8");

/** A layout that outgrows its budget is doing a second job; split it, do not raise the number. */
const BUDGETS: Record<string, number> = {
	"scroll-layout.ts": 383,
	"scroll-presses.ts": 100,
	"scroll-speed.ts": 40,
	"scroll-spacers.ts": 70,
	"scroll-words.ts": 40,
	"jump-target.ts": 40,
	"jump-context.ts": 33,
	"mouse-presses.ts": 100,
	"touch-presses.ts": 70,
	"page-layout.ts": 325,
	"page-chunks.ts": 120,
	"page-geometry.ts": 120,
	"reader-geometry.ts": 100,
	"page-move.ts": 60,
	"page-drag.ts": 165,
	"page-direction.ts": 40,
	"page-screens.ts": 50,
	"page-wheel.ts": 25,
	"book-end.ts": 25,
	"scroll-end.ts": 60,
	"layout.ts": 140,
	"idle.ts": 30,
	"image-relayout.ts": 35,
};

describe("reader layout modules", () => {
	it("each module has a budget", () => {
		expect(modules.sort()).toEqual(Object.keys(BUDGETS).sort());
	});

	it.each(Object.entries(BUDGETS))("%s stays within %i lines", (file, budget) => {
		expect(source(file).split("\n").length).toBeLessThanOrEqual(budget);
	});

	it("uses no list virtualization and no content-visibility", () => {
		for (const file of modules) {
			expect(source(file)).not.toMatch(/from "(virtua|react-window|react-virtuoso)/);
			expect(source(file)).not.toMatch(/contentVisibility|content-visibility/);
		}
		expect(readFileSync(join(dir, "../dom/reader.css"), "utf8")).not.toMatch(/content-visibility/);
	});
});
