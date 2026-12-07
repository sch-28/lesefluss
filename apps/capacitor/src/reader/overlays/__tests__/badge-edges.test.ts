import { describe, expect, it } from "vitest";
import { keepBadgeInClip } from "../badge-edges";

const rect = (left: number, top: number, width = 40, height = 20) =>
	({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;

function chunkAt(left: number, width: number, gap: number) {
	const clip = document.createElement("div");
	clip.className = "lf-pages-clip";
	const chunk = document.createElement("div");
	chunk.style.columnGap = `${gap}px`;
	clip.append(chunk);
	chunk.getBoundingClientRect = () => rect(left, 0, width, 800);
	return chunk;
}

describe("a glossary badge at a page's left edge (LESE-275)", () => {
	it("moves inside on every page's first column, however far the strip is turned", () => {
		const badge = document.createElement("span");
		const turnedTwoPages = chunkAt(-2 * 360, 340, 20);
		keepBadgeInClip(badge, rect(-2 * 360 + 3 * 360, 100), turnedTwoPages);
		expect(badge.classList.contains("lf-badge-start"), "page 3's first word").toBe(true);
		keepBadgeInClip(badge, rect(-2 * 360 + 360 + 50, 100), turnedTwoPages);
		expect(badge.classList.contains("lf-badge-start"), "a word inside page 1").toBe(false);
	});

	it("drops below on a column's first line only, and never moves in outside the page view", () => {
		const badge = document.createElement("span");
		const chunk = chunkAt(0, 340, 0);
		keepBadgeInClip(badge, rect(100, 2), chunk);
		expect(badge.classList.contains("lf-badge-low")).toBe(true);
		keepBadgeInClip(badge, rect(100, 60), chunk);
		expect(badge.classList.contains("lf-badge-low")).toBe(false);
		chunk.remove();
		keepBadgeInClip(badge, rect(0, 60), chunk);
		expect(badge.classList.contains("lf-badge-start")).toBe(false);
	});
});
