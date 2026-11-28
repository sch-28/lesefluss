import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (...args: unknown[]) => void;

function fakePage() {
	const listeners = new Map<string, Listener>();
	return {
		send: vi.fn(),
		isDestroyed: () => false,
		on: (name: string, listener: Listener) => listeners.set(name, listener),
		emit: (name: string, ...args: unknown[]) => listeners.get(name)?.(...args),
	};
}

let page = fakePage();

vi.mock("electron", () => ({ app: { isPackaged: true, on: vi.fn() } }));
vi.mock("./window", () => ({ getMainWindow: () => ({ webContents: page }) }));
vi.mock("./protocol", () => ({ APP_ORIGIN: "app://localhost" }));

type DeepLink = typeof import("./deep-link");
let deepLink: DeepLink;
type Page = Parameters<DeepLink["drainColdStartUrls"]>[0];
type Win = Parameters<DeepLink["watchForPageReload"]>[0];

beforeEach(async () => {
	vi.resetModules();
	page = fakePage();
	deepLink = await import("./deep-link");
});

describe("extractDeepLinkUrls", () => {
	it("keeps lesefluss:// arguments in any case and drops the rest", () => {
		expect(
			deepLink.extractDeepLinkUrls([
				"/usr/bin/lesefluss",
				"--no-sandbox",
				"lesefluss://auth?code=1",
				"LESEFLUSS://Book/2",
				"https://lesefluss.app/b/3",
				"lesefluss:/missing-slash",
			]),
		).toEqual(["lesefluss://auth?code=1", "LESEFLUSS://Book/2"]);
	});

	it("drops an overlong link and caps how many one argv carries", () => {
		const long = `lesefluss://x/${"a".repeat(deepLink.MAX_URL_LENGTH)}`;
		expect(deepLink.extractDeepLinkUrls([long])).toEqual([]);
		const many = Array.from({ length: 40 }, (_, i) => `lesefluss://n/${i}`);
		expect(deepLink.extractDeepLinkUrls(many)).toHaveLength(deepLink.MAX_PENDING);
	});
});

describe("cold start and delivery", () => {
	it("hands the cold-start links to the page once", () => {
		deepLink.queueColdStartUrls(["electron", ".", "lesefluss://a"]);
		expect(deepLink.drainColdStartUrls(page as unknown as Page)).toEqual(["lesefluss://a"]);
		expect(deepLink.drainColdStartUrls(page as unknown as Page)).toEqual([]);
	});

	it("queues links until the page has asked, then sends them", () => {
		deepLink.deliverDeepLinks(["lesefluss://early"]);
		expect(page.send).not.toHaveBeenCalled();
		expect(deepLink.drainColdStartUrls(page as unknown as Page)).toEqual(["lesefluss://early"]);

		deepLink.deliverDeepLinks(["lesefluss://hot"]);
		expect(page.send).toHaveBeenCalledTimes(1);
		expect(page.send).toHaveBeenCalledWith("deep-link:url", ["lesefluss://hot"]);
		expect(deepLink.drainColdStartUrls(page as unknown as Page)).toEqual([]);
	});

	it("queues again after the page reloads or crashes, until the new page asks", () => {
		deepLink.watchForPageReload({ webContents: page } as unknown as Win);
		deepLink.drainColdStartUrls(page as unknown as Page);

		page.emit("did-start-navigation", {
			url: "app://localhost/tabs/library",
			isMainFrame: true,
			isSameDocument: true,
		});
		deepLink.deliverDeepLinks(["lesefluss://same-document"]);
		expect(page.send).toHaveBeenCalledTimes(1);

		page.emit("did-start-navigation", {
			url: "app://localhost/",
			isMainFrame: true,
			isSameDocument: false,
		});
		deepLink.deliverDeepLinks(["lesefluss://during-reload"]);
		expect(page.send).toHaveBeenCalledTimes(1);
		expect(deepLink.drainColdStartUrls(page as unknown as Page)).toEqual([
			"lesefluss://during-reload",
		]);

		page.emit("render-process-gone");
		deepLink.deliverDeepLinks(["lesefluss://after-crash"]);
		expect(page.send).toHaveBeenCalledTimes(1);
	});

	it("keeps sending to a page whose link to another site the guard blocked", () => {
		deepLink.watchForPageReload({ webContents: page } as unknown as Win);
		deepLink.drainColdStartUrls(page as unknown as Page);

		for (const url of ["https://standardebooks.org/", "mailto:hi@example.org"]) {
			page.emit("did-start-navigation", { url, isMainFrame: true, isSameDocument: false });
		}
		deepLink.deliverDeepLinks(["lesefluss://after-blocked-link"]);
		expect(page.send).toHaveBeenCalledWith("deep-link:url", ["lesefluss://after-blocked-link"]);
	});

	it("keeps only the newest links while nobody asks", () => {
		for (let i = 0; i < 40; i++) deepLink.deliverDeepLinks([`lesefluss://n/${i}`]);
		const drained = deepLink.drainColdStartUrls(page as unknown as Page);
		expect(drained).toHaveLength(deepLink.MAX_PENDING);
		expect(drained.at(-1)).toBe("lesefluss://n/39");
	});
});

describe("Linux scheme handler", () => {
	it("writes the link as the lone %u and quotes only what needs it", () => {
		expect(deepLink.schemeHandlerEntry(["/opt/Lesefluss.AppImage"])).toContain(
			"Exec=/opt/Lesefluss.AppImage %u",
		);
		expect(deepLink.schemeHandlerEntry(["/home/a b/Lesefluss.AppImage"])).toContain(
			'Exec="/home/a b/Lesefluss.AppImage" %u',
		);
		expect(deepLink.schemeHandlerEntry(["/x"])).toContain("MimeType=x-scheme-handler/lesefluss;");
	});

	it("escapes the reserved characters and refuses a path with a line break", () => {
		expect(deepLink.desktopExecArg("/a/100%/$HOME")).toBe('"/a/100%%/\\\\$HOME"');
		expect(deepLink.schemeHandlerEntry(["/a\nExec=evil"])).toBeNull();
		expect(deepLink.schemeHandlerEntry([])).toBeNull();
	});

	it("trusts APPIMAGE only for the binary inside its own APPDIR", () => {
		const env = { APPIMAGE: "/opt/Lesefluss.AppImage", APPDIR: "/tmp/.mount_Lese" };
		expect(deepLink.ownAppImage(env, "/tmp/.mount_Lese/lesefluss", true)).toBe(
			"/opt/Lesefluss.AppImage",
		);
		// Started from inside another AppImage, which leaves its own APPIMAGE and APPDIR behind.
		expect(deepLink.ownAppImage(env, "/usr/lib/lesefluss/lesefluss", true)).toBeNull();
		expect(deepLink.ownAppImage(env, "/tmp/.mount_Lese-other/lesefluss", true)).toBeNull();
		expect(deepLink.ownAppImage(env, "/tmp/.mount_Lese/lesefluss", false)).toBeNull();
		expect(deepLink.ownAppImage({ APPIMAGE: env.APPIMAGE }, "/x/lesefluss", true)).toBeNull();
	});

	it("follows XDG_DATA_HOME when it is absolute", () => {
		expect(deepLink.applicationsDir({ XDG_DATA_HOME: "/data" }, "/home/u")).toBe(
			"/data/applications",
		);
		expect(deepLink.applicationsDir({ XDG_DATA_HOME: "rel" }, "/home/u")).toBe(
			"/home/u/.local/share/applications",
		);
		expect(deepLink.applicationsDir({}, "/home/u")).toBe("/home/u/.local/share/applications");
	});
});

describe("toggle links", () => {
	it("are told apart and never delivered to the page", () => {
		expect(deepLink.isToggleLink("lesefluss://toggle")).toBe(true);
		expect(deepLink.isToggleLink("LESEFLUSS://toggle/")).toBe(true);
		expect(deepLink.isToggleLink("lesefluss://toggle/x")).toBe(false);
		expect(
			deepLink.extractDeepLinkUrls(["lesefluss://toggle", "lesefluss://auth-callback?code=1"]),
		).toEqual(["lesefluss://auth-callback?code=1"]);
	});

	it("a second start asks for a toggle by --toggle or the link", () => {
		expect(deepLink.wantsToggle(["/usr/bin/lesefluss", "--toggle"], "--toggle")).toBe(true);
		expect(deepLink.wantsToggle(["/usr/bin/lesefluss", "lesefluss://toggle"], "--toggle")).toBe(
			true,
		);
		expect(deepLink.wantsToggle(["/usr/bin/lesefluss"], "--toggle")).toBe(false);
	});
});

describe("createLinkThrottle", () => {
	it("lets one through per interval and at most max per window", () => {
		let now = 0;
		const allow = deepLink.createLinkThrottle(
			{ minIntervalMs: 400, max: 3, windowMs: 10_000 },
			() => now,
		);
		expect(allow()).toBe(true);
		now = 100;
		expect(allow()).toBe(false);
		now = 500;
		expect(allow()).toBe(true);
		now = 1_000;
		expect(allow()).toBe(true);
		now = 2_000;
		expect(allow()).toBe(false);
		now = 10_001;
		expect(allow()).toBe(true);
	});
});
