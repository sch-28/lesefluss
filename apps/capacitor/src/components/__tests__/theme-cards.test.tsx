import { READER_THEMES } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../test/render";
import { THEME_REGISTRY } from "../../theme/registry";
import { ThemeCards } from "../appearance-pickers";

describe("theme cards (Settings, the reader's Aa menu and onboarding)", () => {
	it("offer every theme the synced setting can hold, so none is missing from the pickers", () => {
		expect(THEME_REGISTRY.map((t) => t.id).sort()).toEqual([...READER_THEMES].sort());
	});

	it("list every registry theme in its order, each swatch in that theme's own colours", async () => {
		const onChange = vi.fn();
		const rendered = await render(<ThemeCards value="sepia" onChange={onChange} />);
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
