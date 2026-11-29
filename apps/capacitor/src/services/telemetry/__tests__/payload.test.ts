import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/app", () => ({
	App: {
		getInfo: async () => {
			if (platform === "web") throw new Error("Not implemented on web.");
			return { version: "1.6.0" };
		},
	},
}));
let platform = "android";
vi.mock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => platform } }));
vi.mock("../../sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.app",
	syncAuthClient: null,
}));

const BOOX_UA =
	"Mozilla/5.0 (Linux; Android 11; NovaAir2 Build/RKQ1.210614.002; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/149.0.7827.159 Safari/537.36";

beforeEach(() => {
	localStorage.setItem("lesefluss:telemetry-enabled", "true");
});

afterEach(() => {
	localStorage.clear();
	platform = "android";
	vi.unstubAllGlobals();
	// The module throttles repeat events of a type; each test needs a fresh copy.
	vi.resetModules();
});

async function sentBody(userAgent: string) {
	vi.stubGlobal("navigator", { userAgent });
	const fetchMock = vi.fn().mockResolvedValue({ ok: true });
	vi.stubGlobal("fetch", fetchMock);
	const { reportEvent } = await import("../index");
	reportEvent("db_write_error", { message: "disk full" });
	await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
	const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
	return { url, body: JSON.parse(init.body as string) };
}

describe("telemetry payload", () => {
	it("never carries a credential in the message or the extra", async () => {
		vi.stubGlobal("navigator", { userAgent: BOOX_UA });
		const fetchMock = vi.fn().mockResolvedValue({ ok: true });
		vi.stubGlobal("fetch", fetchMock);
		const { reportEvent } = await import("../index");
		reportEvent("db_write_error", {
			message: "GET https://jan:hunter2@nas.local/opds failed",
			extra: { url: "https://b.example/k?X-Amz-Signature=sigzz9qq", password: "hunter2" },
		});
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		const sent = (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string;
		expect(sent).not.toMatch(/hunter2|sigzz9qq/);
		expect(JSON.parse(sent).message).toBe("GET https://nas.local/opds failed");
	});

	it("carries the WebView version next to the OS version", async () => {
		const { url, body } = await sentBody(BOOX_UA);
		expect(url).toBe("https://lesefluss.app/api/telemetry");
		expect(body).toMatchObject({
			type: "db_write_error",
			message: "disk full",
			version: "1.6.0",
			platform: "android",
			os: "Android 11",
			webview: "149.0.7827.159",
		});
	});

	it("leaves the WebView version out when the engine is not Chromium", async () => {
		const { body } = await sentBody(
			"Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
		);
		expect(body).not.toHaveProperty("webview");
	});

	it("sends nothing from the web app, even with a sync URL configured", async () => {
		platform = "web";
		vi.stubGlobal("navigator", { userAgent: BOOX_UA });
		const fetchMock = vi.fn().mockResolvedValue({ ok: true });
		vi.stubGlobal("fetch", fetchMock);
		const { reportEvent } = await import("../index");
		reportEvent("db_write_error", { message: "disk full" });
		// One macrotask lets every queued microtask of send() run first.
		await new Promise((resolve) => setTimeout(resolve));
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("telemetry consent", () => {
	async function load() {
		vi.stubGlobal("navigator", { userAgent: BOOX_UA });
		const fetchMock = vi.fn().mockResolvedValue({ ok: true });
		vi.stubGlobal("fetch", fetchMock);
		const telemetry = await import("../index");
		const settle = () => new Promise((resolve) => setTimeout(resolve));
		return { ...telemetry, fetchMock, settle };
	}

	it("sends nothing on an install or update that never touched the setting", async () => {
		localStorage.clear();
		const { reportEvent, isTelemetryEnabled, fetchMock, settle } = await load();
		expect(isTelemetryEnabled()).toBe(false);
		reportEvent("db_write_error", { message: "disk full" });
		await settle();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("starts sending once turned on, and stops at once when turned off", async () => {
		localStorage.clear();
		const { reportEvent, setTelemetryEnabled, fetchMock, settle } = await load();
		setTelemetryEnabled(true);
		reportEvent("db_write_error");
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		setTelemetryEnabled(false);
		reportEvent("position_save_failed");
		await settle();
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(localStorage.getItem("lesefluss:telemetry-enabled")).toBe("false");
	});
});

describe("telemetry in the desktop app", () => {
	const ELECTRON_UA =
		"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) lesefluss/3.1.0 Chrome/140.0.7339.41 Electron/38.0.0 Safari/537.36";

	beforeEach(() => {
		platform = "web";
		(window as unknown as Record<string, unknown>).__LESEFLUSS_DESKTOP__ = {
			platform: "linux",
			version: "3.1.0",
		};
	});
	afterEach(() => {
		delete (window as unknown as Record<string, unknown>).__LESEFLUSS_DESKTOP__;
	});

	it("sends nothing on a fresh install or an update that never touched the setting", async () => {
		localStorage.clear();
		vi.stubGlobal("navigator", { userAgent: ELECTRON_UA });
		const fetchMock = vi.fn().mockResolvedValue({ ok: true });
		vi.stubGlobal("fetch", fetchMock);
		const { reportEvent, isTelemetryEnabled } = await import("../index");
		expect(isTelemetryEnabled()).toBe(false);
		expect(reportEvent("db_write_error")).toBe(false);
		await new Promise((resolve) => setTimeout(resolve));
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("once turned on, sends the same event as Android, as the desktop platform", async () => {
		const { body } = await sentBody(ELECTRON_UA);
		expect(body).toMatchObject({
			type: "db_write_error",
			message: "disk full",
			platform: "desktop",
			version: "3.1.0",
			os: "linux",
			webview: "140.0.7339.41",
		});
		expect(Object.keys(body).sort()).toEqual(
			["at", "message", "os", "platform", "sessionId", "type", "version", "webview"].sort(),
		);
	});
});
