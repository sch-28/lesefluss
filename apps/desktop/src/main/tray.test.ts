import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: true, on: vi.fn() }, Menu: {}, Tray: class {} }));
vi.mock("./app-icon", () => ({ appIcon: () => null }));

const { continueLabel, isTrayAvailable, trayMenuItems } = await import("./tray");

describe("continueLabel", () => {
	it("quotes the title and shows & as itself", () => {
		expect(continueLabel("Pride & Prejudice")).toBe("Continue “Pride && Prejudice”");
	});

	it("cuts a long title and drops control characters", () => {
		const label = continueLabel(`A\nB‮${"x".repeat(80)}`);
		expect(label).not.toMatch(/[\n‮]/);
		expect(label.endsWith("…”")).toBe(true);
		expect(label.length).toBeLessThanOrEqual("Continue “”".length + 40);
	});
});

describe("trayMenuItems", () => {
	const labels = (items: ReturnType<typeof trayMenuItems>) =>
		items.map((item) => (item.action === "separator" ? "-" : item.label));

	it("Show or Hide with the shortcut, Continue for a book in progress, Settings, Quit", () => {
		const items = trayMenuItems({
			isVisible: true,
			accelerator: "Control+Alt+L",
			continueTitle: "Dune",
		});
		expect(labels(items)).toEqual([
			"Hide Lesefluss",
			"Continue “Dune”",
			"-",
			"Settings",
			"-",
			"Quit Lesefluss",
		]);
		expect(items[0]).toMatchObject({ accelerator: "Control+Alt+L" });
	});

	it("no Continue without a book, no accelerator without a shortcut", () => {
		const items = trayMenuItems({ isVisible: false, accelerator: "", continueTitle: null });
		expect(labels(items)).toEqual(["Show Lesefluss", "-", "Settings", "-", "Quit Lesefluss"]);
		expect(items[0]).not.toHaveProperty("accelerator");
	});
});

describe("isTrayAvailable", () => {
	it("is missing only on GNOME without a StatusNotifier host", () => {
		expect(isTrayAvailable({ platform: "linux", desktop: "GNOME", hasWatcher: false })).toBe(false);
		expect(isTrayAvailable({ platform: "linux", desktop: "ubuntu:GNOME", hasWatcher: null })).toBe(
			false,
		);
		expect(isTrayAvailable({ platform: "linux", desktop: "GNOME", hasWatcher: true })).toBe(true);
		expect(isTrayAvailable({ platform: "linux", desktop: "KDE", hasWatcher: null })).toBe(true);
		expect(isTrayAvailable({ platform: "win32", desktop: undefined, hasWatcher: null })).toBe(true);
	});
});
