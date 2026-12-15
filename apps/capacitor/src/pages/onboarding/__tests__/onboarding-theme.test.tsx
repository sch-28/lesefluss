import { describe, expect, it, vi } from "vitest";
import { click, render } from "../../../test/render";
import ThemeStep from "../steps/theme";

const themeState = vi.hoisted(() => ({
	selectedTheme: "light",
	activeSide: "light",
	appearanceMode: "light",
	isEinkMode: false,
	customThemes: [] as unknown[],
	setTheme: vi.fn(),
	setAppearanceMode: vi.fn(),
}));
vi.mock("../../../contexts/theme-context", async (importActual) => ({
	...(await importActual<typeof import("../../../contexts/theme-context")>()),
	useTheme: () => themeState,
}));
vi.mock("../../../hooks/use-appearance-settings", async (importActual) => ({
	...(await importActual<typeof import("../../../hooks/use-appearance-settings")>()),
	useAppearanceSettings: () => ({ setEinkMode: vi.fn() }),
}));

describe("onboarding theme step", () => {
	it("offers Light, Dark and System and switches the mode in one tap", async () => {
		const view = await render(<ThemeStep />);
		const modes = [
			...view.container.querySelectorAll<HTMLElement>("[data-testid=mode-switch] button"),
		];
		expect(modes.map((b) => b.textContent?.trim())).toEqual(["Light", "Dark", "System"]);

		await click(modes[2] as HTMLElement);
		expect(themeState.setAppearanceMode).toHaveBeenCalledWith("system");
	});
});
