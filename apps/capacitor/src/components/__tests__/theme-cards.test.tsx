import { READER_THEMES } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../test/render";
import { legacyThemeFor, THEME_REGISTRY, themesFor } from "../../theme/registry";
import { ThemeCards } from "../appearance-pickers";

describe("theme cards (Settings, the reader's Aa menu and onboarding)", () => {
	it("offer every theme the synced setting can hold, so none is missing from the pickers", () => {
		const ids: string[] = THEME_REGISTRY.map((t) => t.id);
		for (const legacy of READER_THEMES) expect(ids).toContain(legacy);
	});

	it("map every theme to one the older apps know, of the same side", () => {
		for (const t of THEME_REGISTRY) {
			const legacy = legacyThemeFor(t.id);
			expect(READER_THEMES).toContain(legacy);
			expect(THEME_REGISTRY.find((d) => d.id === legacy)?.mode).toBe(t.mode);
		}
		expect(legacyThemeFor("sepia")).toBe("sepia");
		expect(legacyThemeFor("ivory")).toBe("light");
		expect(legacyThemeFor("terminal")).toBe("dark");
	});

	it("split into a light and a dark set, at least five each", () => {
		expect(themesFor("light").length).toBeGreaterThanOrEqual(5);
		expect(themesFor("dark").length).toBeGreaterThanOrEqual(5);
		expect(themesFor("light").every((t) => t.mode === "light")).toBe(true);
		expect(themesFor("dark").map((t) => t.id)).toContain("high-contrast");
	});

	it("list every registry theme in its order, each swatch in that theme's own colours", async () => {
		const onChange = vi.fn();
		const rendered = await render(
			<ThemeCards themes={THEME_REGISTRY} value="sepia" onChange={onChange} />,
		);
		const cards = [...rendered.container.querySelectorAll("button")];
		expect(cards.map((c) => c.getAttribute("aria-label"))).toEqual(
			THEME_REGISTRY.map((t) => t.label),
		);
		cards.forEach((card, i) => {
			const swatch = card.querySelector("span");
			for (const cls of THEME_REGISTRY[i].swatch.split(" ")) {
				expect(swatch?.classList.contains(cls), `${THEME_REGISTRY[i].id} ${cls}`).toBe(true);
			}
		});
		expect(cards.map((c) => c.getAttribute("aria-pressed"))).toEqual(
			THEME_REGISTRY.map((t) => String(t.id === "sepia")),
		);
		cards[THEME_REGISTRY.length - 1].click();
		expect(onChange).toHaveBeenCalledWith(THEME_REGISTRY[THEME_REGISTRY.length - 1].id);
	});
});
