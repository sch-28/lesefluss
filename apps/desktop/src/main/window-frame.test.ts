import { describe, expect, it } from "vitest";
import { decodeFrame, encodeFrame } from "../shared/ipc-contract";
import { chooseWindowFrame, isHyprland } from "./window-frame";

describe("chooseWindowFrame", () => {
	it("draws its own bar with all three buttons on Linux desktops that honour them", () => {
		for (const desktop of ["GNOME", "ubuntu:GNOME", "KDE", undefined]) {
			expect(chooseWindowFrame({ platform: "linux", desktop, useSystemTitleBar: false })).toEqual({
				frame: "custom",
				controls: "all",
			});
		}
	});

	it("keeps only close on Hyprland, which tiles and ignores minimise and maximise", () => {
		expect(
			chooseWindowFrame({ platform: "linux", desktop: "Hyprland", useSystemTitleBar: false }),
		).toEqual({ frame: "custom", controls: "close" });
	});

	it("leaves the buttons to Windows' own overlay", () => {
		expect(
			chooseWindowFrame({ platform: "win32", desktop: undefined, useSystemTitleBar: false }),
		).toEqual({ frame: "custom", controls: "native" });
	});

	it("hands the frame back to the desktop when the user asks for the system title bar", () => {
		for (const platform of ["linux", "win32"] as const) {
			expect(chooseWindowFrame({ platform, desktop: "Hyprland", useSystemTitleBar: true })).toEqual(
				{
					frame: "system",
				},
			);
		}
	});
});

describe("the frame on the preload's command line", () => {
	it("survives the round trip and falls back to the system frame for anything else", () => {
		for (const frame of [
			{ frame: "system" },
			{ frame: "custom", controls: "all" },
			{ frame: "custom", controls: "close" },
			{ frame: "custom", controls: "native" },
		] as const) {
			expect(decodeFrame(encodeFrame(frame))).toEqual(frame);
		}
		expect(decodeFrame(undefined)).toEqual({ frame: "system" });
		expect(decodeFrame("custom:evil")).toEqual({ frame: "system" });
	});
});

it("tells Hyprland from XDG_CURRENT_DESKTOP, a list of names", () => {
	expect(isHyprland("Hyprland")).toBe(true);
	expect(isHyprland("ubuntu:GNOME")).toBe(false);
	expect(isHyprland(undefined)).toBe(false);
});
