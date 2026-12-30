import { DEFAULT_SETTINGS } from "@lesefluss/core";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../services/db/hooks", () => ({ queryHooks: {} }));

const { autoScrollSpeedFor, tapZonesFor } = await import("../use-reader-input-settings");

describe("reader input settings as stored", () => {
	it("reads a known tap-zone preset, and anything else as the default", () => {
		expect(tapZonesFor("swapped")).toBe("swapped");
		expect(tapZonesFor("forward")).toBe("forward");
		for (const value of [null, undefined, "", "sideways"]) {
			expect(tapZonesFor(value)).toBe(DEFAULT_SETTINGS.TAP_ZONES);
		}
	});

	it("keeps the auto-scroll speed inside its range, and a missing one at the default", () => {
		expect(autoScrollSpeedFor(40)).toBe(40);
		expect(autoScrollSpeedFor(1)).toBe(4);
		expect(autoScrollSpeedFor(500)).toBe(80);
		expect(autoScrollSpeedFor(null)).toBe(DEFAULT_SETTINGS.AUTO_SCROLL_SPEED);
		expect(autoScrollSpeedFor(Number.NaN)).toBe(DEFAULT_SETTINGS.AUTO_SCROLL_SPEED);
	});
});
