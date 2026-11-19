import { afterEach, describe, expect, it, vi } from "vitest";
import { installGuideKind, iosBrowser } from "../platform";

const IPHONE_SAFARI =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15";
const IPHONE_CHROME =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.119 Mobile/15E148 Safari/604.1";
const IPHONE_FIREFOX =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/141.0 Mobile/15E148 Safari/605.1.15";
const IPHONE_INSTAGRAM =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 390.0.0.28.85";
const ANDROID_CHROME =
	"Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const DESKTOP_CHROME =
	"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

const phone = (userAgent: string) => ({ userAgent, platform: "iPhone", maxTouchPoints: 5 });

describe("iosBrowser", () => {
	it("finds Safari on iPhone, and on an iPad that reports itself as a Mac", () => {
		expect(iosBrowser(phone(IPHONE_SAFARI))).toBe("safari");
		expect(iosBrowser({ userAgent: IPAD_AS_MAC, platform: "MacIntel", maxTouchPoints: 5 })).toBe(
			"safari",
		);
	});

	it("tells other iOS browsers and in-app views apart from Safari", () => {
		for (const ua of [IPHONE_CHROME, IPHONE_FIREFOX, IPHONE_INSTAGRAM]) {
			expect(iosBrowser(phone(ua)), ua).toBe("other");
		}
	});

	it("is null on Android and desktop, a Mac with Safari included", () => {
		expect(
			iosBrowser({ userAgent: ANDROID_CHROME, platform: "Linux armv8l", maxTouchPoints: 5 }),
		).toBeNull();
		expect(
			iosBrowser({ userAgent: DESKTOP_CHROME, platform: "Linux x86_64", maxTouchPoints: 0 }),
		).toBeNull();
		expect(
			iosBrowser({ userAgent: IPAD_AS_MAC, platform: "MacIntel", maxTouchPoints: 0 }),
		).toBeNull();
	});
});

describe("installGuideKind", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		Reflect.deleteProperty(navigator, "standalone");
	});

	function stubIphoneSafari(standalone: boolean) {
		vi.stubGlobal("navigator", {
			...navigator,
			userAgent: IPHONE_SAFARI,
			platform: "iPhone",
			maxTouchPoints: 5,
			standalone,
		});
		vi.stubGlobal(
			"matchMedia",
			vi.fn(() => ({ matches: false })),
		);
	}

	it("offers the guide in an iPhone Safari tab", () => {
		stubIphoneSafari(false);
		expect(installGuideKind()).toBe("safari");
	});

	it("offers nothing once the app runs from the Home Screen", () => {
		stubIphoneSafari(true);
		expect(installGuideKind()).toBeNull();
	});

	it("offers nothing in the native app, whatever its user agent", async () => {
		stubIphoneSafari(false);
		vi.resetModules();
		vi.doMock("@capacitor/core", () => ({ Capacitor: { getPlatform: () => "ios" } }));
		const native = await import("../platform");
		expect(native.installGuideKind()).toBeNull();
		vi.doUnmock("@capacitor/core");
	});
});
