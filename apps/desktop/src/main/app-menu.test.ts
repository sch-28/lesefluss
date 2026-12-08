import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const showMessageBox = vi.fn();
const handle = vi.fn();

vi.mock("electron", () => ({
	app: { isPackaged: true, on: vi.fn() },
	dialog: { showMessageBox },
	ipcMain: { handle },
}));
vi.mock("./window", () => ({ getMainWindow: () => null }));
vi.mock("./protocol", () => ({ APP_ORIGIN: "app://localhost" }));
const senderWindow = vi.fn((_event: unknown): unknown => null);
vi.mock("./ipc", () => ({ senderWindow }));

let iconFile = "";
vi.mock("./app-icon", () => ({ appIconPath: () => iconFile }));
const runOutsideAppImage = vi.fn(async () => {});
vi.mock("./deep-link", async (importOriginal) => ({
	...(await importOriginal<typeof import("./deep-link")>()),
	runOutsideAppImage,
}));

type AppMenu = typeof import("./app-menu");
let appMenu: AppMenu;
let root = "";
let dataHome = "";
let userData = "";
const savedEnv = { HOME: process.env.HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME };

beforeEach(async () => {
	// Never the real home: every write lands in a throwaway folder.
	root = mkdtempSync(path.join(os.tmpdir(), "lesefluss-app-menu-"));
	dataHome = path.join(root, "data");
	userData = path.join(root, "profile");
	iconFile = path.join(root, "icon-512.png");
	writeFileSync(iconFile, "PNG");
	mkdirSync(userData);
	process.env.HOME = path.join(root, "home");
	process.env.XDG_DATA_HOME = dataHome;
	showMessageBox.mockReset();
	runOutsideAppImage.mockClear();
	vi.resetModules();
	appMenu = await import("./app-menu");
});

afterEach(() => {
	process.env.HOME = savedEnv.HOME;
	if (savedEnv.XDG_DATA_HOME === undefined) delete process.env.XDG_DATA_HOME;
	else process.env.XDG_DATA_HOME = savedEnv.XDG_DATA_HOME;
	rmSync(root, { recursive: true, force: true });
});

const entryFile = () => path.join(dataHome, "applications", "lesefluss.desktop");
const iconTarget = () =>
	path.join(dataHome, "icons", "hicolor", "512x512", "apps", "lesefluss.png");

function fakeWindow(isLoading = false) {
	const listeners = new Map<string, () => void>();
	return {
		webContents: {
			isLoading: () => isLoading,
			once: (name: string, listener: () => void) => listeners.set(name, listener),
		},
		emit: (name: string) => listeners.get(name)?.(),
	};
}
type Win = Parameters<AppMenu["offerAppMenuOnce"]>[0];

describe("appMenuEntry", () => {
	it("starts the AppImage with the links, named like the window so the launcher groups them", () => {
		const entry = appMenu.appMenuEntry("/home/me/Apps/Lese fluss.AppImage");
		expect(entry).toContain('Exec="/home/me/Apps/Lese fluss.AppImage" %U\n');
		expect(entry).toContain("Icon=lesefluss\n");
		expect(entry).toContain("StartupWMClass=lesefluss\n");
		expect(entry).toContain("Name=Lesefluss\n");
		expect(entry).not.toContain("NoDisplay");
	});

	it("writes nothing for a path with a line break", () => {
		expect(appMenu.appMenuEntry("/tmp/a\nExec=evil")).toBeNull();
		expect(appMenu.appMenuEntry("")).toBeNull();
	});
});

it("puts the entry and the icon under XDG_DATA_HOME, else ~/.local/share", () => {
	expect(appMenu.appMenuPaths({ XDG_DATA_HOME: "/d" }, "/home/u")).toEqual({
		appsDir: "/d/applications",
		entry: "/d/applications/lesefluss.desktop",
		iconDir: "/d/icons/hicolor/512x512/apps",
		icon: "/d/icons/hicolor/512x512/apps/lesefluss.png",
	});
	expect(appMenu.appMenuPaths({}, "/home/u").icon).toBe(
		"/home/u/.local/share/icons/hicolor/512x512/apps/lesefluss.png",
	);
});

describe("the switch in an AppImage", () => {
	it("on writes the entry and the icon, off removes both", async () => {
		await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
		expect(appMenu.appMenuStatus()).toBe(false);

		await expect(appMenu.setAppMenuEntry(true)).resolves.toBe(true);
		expect(readFileSync(entryFile(), "utf8")).toContain("Exec=/opt/Lesefluss.AppImage %U\n");
		expect(readFileSync(iconTarget(), "utf8")).toBe("PNG");
		expect(appMenu.appMenuStatus()).toBe(true);
		expect(runOutsideAppImage).toHaveBeenCalledWith("update-desktop-database", [
			path.join(dataHome, "applications"),
		]);

		await expect(appMenu.setAppMenuEntry(false)).resolves.toBe(false);
		expect(existsSync(entryFile())).toBe(false);
		expect(existsSync(iconTarget())).toBe(false);
		expect(appMenu.appMenuStatus()).toBe(false);
	});

	it("an entry from an earlier start follows the AppImage to its new path", async () => {
		await appMenu.initAppMenu("/home/me/Downloads/Lesefluss.AppImage");
		await appMenu.setAppMenuEntry(true);

		vi.resetModules();
		appMenu = await import("./app-menu");
		await appMenu.initAppMenu("/home/me/Applications/Lesefluss.AppImage");
		expect(readFileSync(entryFile(), "utf8")).toContain(
			"Exec=/home/me/Applications/Lesefluss.AppImage %U\n",
		);
	});

	it("never rewrites or removes a lesefluss.desktop it did not write (LESE-406)", async () => {
		const foreign = "[Desktop Entry]\nName=Lesefluss\nExec=/usr/bin/lesefluss %U\n";
		mkdirSync(path.dirname(entryFile()), { recursive: true });
		writeFileSync(entryFile(), foreign);
		await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
		expect(appMenu.appMenuStatus()).toBe(false);
		await expect(appMenu.setAppMenuEntry(false)).resolves.toBe(false);
		await expect(appMenu.setAppMenuEntry(true)).rejects.toThrow(/in the way/);
		expect(readFileSync(entryFile(), "utf8")).toBe(foreign);
		appMenu.offerAppMenuOnce(fakeWindow() as unknown as Win, userData, false);
		expect(showMessageBox).not.toHaveBeenCalled();
	});

	it("marks its own entry", async () => {
		await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
		await appMenu.setAppMenuEntry(true);
		expect(readFileSync(entryFile(), "utf8")).toContain("\nX-Lesefluss-AppImage=true\n");
	});

	it("a start without an entry adds none", async () => {
		await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
		expect(existsSync(entryFile())).toBe(false);
	});
});

describe("outside an AppImage (deb, Windows, dev)", () => {
	it("has no switch, writes nothing and never asks", async () => {
		await appMenu.initAppMenu(null);
		expect(appMenu.appMenuStatus()).toBeNull();
		await expect(appMenu.setAppMenuEntry(true)).rejects.toThrow();
		appMenu.offerAppMenuOnce(fakeWindow() as unknown as Win, userData, false);
		expect(showMessageBox).not.toHaveBeenCalled();
		expect(existsSync(path.join(dataHome, "applications"))).toBe(false);
		expect(existsSync(path.join(dataHome, "icons"))).toBe(false);
	});
});

describe("the first-start offer", () => {
	it("asks once after the page loaded, and yes adds the entry", async () => {
		showMessageBox.mockResolvedValue({ response: 0 });
		await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
		const win = fakeWindow(true);
		appMenu.offerAppMenuOnce(win as unknown as Win, userData, false);
		expect(showMessageBox).not.toHaveBeenCalled();

		win.emit("did-finish-load");
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(showMessageBox.mock.calls[0][1].message).toBe("Add Lesefluss to the app menu?");
		expect(showMessageBox.mock.calls[0][1].detail).toContain("Downloads");
		await vi.waitFor(() => expect(existsSync(entryFile())).toBe(true));

		appMenu.offerAppMenuOnce(fakeWindow() as unknown as Win, userData, false);
		expect(showMessageBox).toHaveBeenCalledTimes(1);
	});

	it("Not now writes nothing and does not ask again", async () => {
		showMessageBox.mockResolvedValue({ response: 1 });
		await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
		appMenu.offerAppMenuOnce(fakeWindow() as unknown as Win, userData, false);
		// Any write a "yes" would start has finished well within this.
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(showMessageBox).toHaveBeenCalledTimes(1);
		expect(existsSync(entryFile())).toBe(false);

		appMenu.offerAppMenuOnce(fakeWindow() as unknown as Win, userData, false);
		expect(showMessageBox).toHaveBeenCalledTimes(1);
	});

	it("is not due with an entry already there, or for a start hidden in the tray", () => {
		const base = {
			appImage: "/a.AppImage",
			hasEntry: false,
			wasOffered: false,
			startHidden: false,
		};
		expect(appMenu.shouldOfferAppMenu(base)).toBe(true);
		expect(appMenu.shouldOfferAppMenu({ ...base, hasEntry: true })).toBe(false);
		expect(appMenu.shouldOfferAppMenu({ ...base, wasOffered: true })).toBe(false);
		expect(appMenu.shouldOfferAppMenu({ ...base, startHidden: true })).toBe(false);
		expect(appMenu.shouldOfferAppMenu({ ...base, appImage: null })).toBe(false);
	});
});

it("the page's switch takes only a boolean", async () => {
	appMenu.registerAppMenuHandler();
	const handler = handle.mock.calls.at(-1)?.[1] as (event: unknown, value: unknown) => unknown;
	expect(() => handler({}, "yes")).toThrow();
});

it("the page's switch refuses a caller outside the app before it writes (LESE-406)", async () => {
	await appMenu.initAppMenu("/opt/Lesefluss.AppImage");
	appMenu.registerAppMenuHandler();
	const handler = handle.mock.calls.at(-1)?.[1] as (event: unknown, value: unknown) => unknown;
	const event = { senderFrame: { url: "https://evil.example" } };
	senderWindow.mockImplementationOnce(() => {
		throw new Error("ipc: refused a call from outside the app");
	});
	expect(() => handler(event, true)).toThrow(/outside the app/);
	expect(senderWindow).toHaveBeenCalledWith(event);
	expect(existsSync(entryFile())).toBe(false);
});
