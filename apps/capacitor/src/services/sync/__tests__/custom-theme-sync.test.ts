import { describe, expect, it } from "vitest";
import type { CustomThemeRow } from "../../db/schema";
import {
	buildCustomThemeMerge,
	customThemeToSync,
	pushableCustomThemes,
} from "../custom-theme-sync";

const ID = "custom:0b7a3c1e-2f4d-4a5b-9c6d-7e8f9a0b1c2d";
const OTHER = "custom:1c8b4d2f-3a5e-4b6c-8d7e-8f9a0b1c2d3e";

function row(over: Partial<CustomThemeRow> = {}): CustomThemeRow {
	return {
		id: ID,
		name: "Dusk",
		mode: "dark",
		background: "#101418",
		foreground: "#e6e1d8",
		surface: "#1a2026",
		accent: "#7fb0d8",
		deleted: false,
		createdAt: 1_000,
		updatedAt: 2_000,
		...over,
	} as CustomThemeRow;
}

describe("custom theme merge", () => {
	it("takes a newer server version, a new theme, and a newer delete or undelete", () => {
		const local = [row()];
		const server = [
			customThemeToSync(row({ name: "Dusk 2", updatedAt: 3_000 })),
			customThemeToSync(
				row({
					id: OTHER,
					name: "Dawn",
					mode: "light",
					background: "#ffffff",
					foreground: "#111111",
					surface: "#f4f4f4",
				}),
			),
		];
		const { upserts, rejected } = buildCustomThemeMerge(local, server);
		expect(rejected).toBe(0);
		expect(upserts.map((r) => r.name)).toEqual(["Dusk 2", "Dawn"]);

		const deleted = buildCustomThemeMerge(local, [
			customThemeToSync(row({ deleted: true, updatedAt: 3_000 })),
		]);
		expect(deleted.upserts[0]?.deleted).toBe(true);
		const undone = buildCustomThemeMerge(
			[row({ deleted: true, updatedAt: 3_000 })],
			[customThemeToSync(row({ updatedAt: 4_000 }))],
		);
		expect(undone.upserts[0]?.deleted).toBe(false);
	});

	it("keeps the local theme when the server's is not newer, and skips tombstones of themes it never had", () => {
		expect(
			buildCustomThemeMerge([row()], [customThemeToSync(row({ name: "Old" }))]).upserts,
		).toEqual([]);
		expect(buildCustomThemeMerge([], [customThemeToSync(row({ deleted: true }))]).upserts).toEqual(
			[],
		);
	});

	it("rejects rows that are no theme: CSS in a colour, extra keys, a foreign id", () => {
		const good = customThemeToSync(row());
		const { upserts, rejected } = buildCustomThemeMerge(
			[],
			[
				{ ...good, colors: { ...good.colors, background: "url(https://x)" } },
				{ ...good, colors: { ...good.colors, extra: "#000000" } },
				{ ...good, themeId: "dark" },
				{ ...good, mode: "sepia" },
				"nonsense",
			],
		);
		expect(upserts).toEqual([]);
		expect(rejected).toBe(5);
	});
});

describe("custom theme push", () => {
	it("sends tombstones too, and keeps an invalid row local", () => {
		const { customThemes, rejected } = pushableCustomThemes([
			row({ deleted: true }),
			row({ id: "custom:not-a-uuid" }),
		]);
		expect(customThemes).toHaveLength(1);
		expect(customThemes[0]?.deleted).toBe(true);
		expect(rejected).toBe(1);
	});
});
