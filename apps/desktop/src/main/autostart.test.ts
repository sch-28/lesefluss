import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: true, on: vi.fn() } }));
vi.mock("./window", () => ({ getMainWindow: () => null }));
vi.mock("./protocol", () => ({ APP_ORIGIN: "app://localhost" }));

const { autostartDir, autostartEntry, wasStartedHidden } = await import("./autostart");

describe("autostartEntry", () => {
	it("starts the app hidden, each argument quoted for the Exec key", () => {
		const entry = autostartEntry(["/home/me/Apps/Lese fluss.AppImage"]);
		expect(entry).toContain('Exec="/home/me/Apps/Lese fluss.AppImage" --hidden\n');
		expect(entry).toContain("Type=Application\n");
		expect(entry).toContain("Terminal=false\n");
	});

	it("writes nothing for a path with a line break", () => {
		expect(autostartEntry(["/tmp/a\nExec=evil"])).toBeNull();
		expect(autostartEntry([])).toBeNull();
	});
});

describe("autostartDir", () => {
	it("follows an absolute XDG_CONFIG_HOME, else ~/.config", () => {
		expect(autostartDir({ XDG_CONFIG_HOME: "/cfg" }, "/home/me")).toBe("/cfg/autostart");
		expect(autostartDir({ XDG_CONFIG_HOME: "relative" }, "/home/me")).toBe(
			"/home/me/.config/autostart",
		);
		expect(autostartDir({}, "/home/me")).toBe("/home/me/.config/autostart");
	});
});

it("tells a start from the login entry by --hidden", () => {
	expect(wasStartedHidden(["/usr/bin/lesefluss", "--hidden"])).toBe(true);
	expect(wasStartedHidden(["/usr/bin/lesefluss"])).toBe(false);
});
