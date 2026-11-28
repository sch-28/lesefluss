import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: true, on: vi.fn() }, globalShortcut: {} }));
vi.mock("./window", () => ({ getMainWindow: () => null }));
vi.mock("./protocol", () => ({ APP_ORIGIN: "app://localhost" }));

const { hotkeyStatus, toggleCommand } = await import("./hotkey");

describe("toggleCommand", () => {
	it("is the installed command, or the AppImage quoted for sh", () => {
		expect(toggleCommand(null)).toBe("lesefluss --toggle");
		expect(toggleCommand("/opt/Lesefluss.AppImage")).toBe("/opt/Lesefluss.AppImage --toggle");
		expect(toggleCommand("/home/me/it's here/L.AppImage")).toBe(
			"'/home/me/it'\\''s here/L.AppImage' --toggle",
		);
	});
});

describe("hotkeyStatus", () => {
	const kde = { platform: "linux" as const, hyprland: false, command: "lesefluss --toggle" };

	it("works when it registered", () => {
		expect(hotkeyStatus("Control+Alt+L", true, kde)).toEqual({
			accelerator: "Control+Alt+L",
			state: "works",
			bindLine: null,
			bindTarget: null,
		});
	});

	it("is taken when it did not, and offers the command for the desktop's own shortcut", () => {
		expect(hotkeyStatus("Control+Alt+L", false, kde)).toMatchObject({
			state: "taken",
			bindLine: "lesefluss --toggle",
			bindTarget: "desktop",
		});
		expect(hotkeyStatus("Control+Alt+L", false, { ...kde, platform: "win32" })).toMatchObject({
			state: "taken",
			bindLine: null,
		});
	});

	it("is off with no shortcut", () => {
		expect(hotkeyStatus("", false, kde)).toMatchObject({ state: "off", bindLine: null });
	});

	it("on Hyprland gives the bind line, even with the shortcut off", () => {
		const hyprland = { ...kde, hyprland: true };
		expect(hotkeyStatus("Control+Alt+L", false, hyprland)).toEqual({
			accelerator: "Control+Alt+L",
			state: "unsupported",
			bindLine: "bind = CTRL ALT, L, exec, lesefluss --toggle",
			bindTarget: "hyprland",
		});
		expect(hotkeyStatus("", false, hyprland)).toMatchObject({
			state: "off",
			bindLine: "bind = CTRL ALT, L, exec, lesefluss --toggle",
		});
	});
});
