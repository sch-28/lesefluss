import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ platform: "android", info: {} as Record<string, unknown> }));
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => native.platform },
	registerPlugin: () => ({ getInfo: async () => native.info }),
}));

describe("systemAnnouncesCopy (LESE-372)", () => {
	beforeEach(() => vi.resetModules());
	const load = async () => (await import("../index")).systemAnnouncesCopy();

	it("is true from Android 13 (API 33) on", async () => {
		native.info = { manufacturer: "Google", brand: "google", model: "Pixel", sdkInt: 33 };
		expect(await load()).toBe(true);
	});

	it("is false before Android 13, on a shell without sdkInt and off Android", async () => {
		native.info = { manufacturer: "Google", brand: "google", model: "Pixel", sdkInt: 32 };
		expect(await load()).toBe(false);
		native.info = { manufacturer: "Google", brand: "google", model: "Pixel" };
		expect(await load()).toBe(false);
		native.platform = "web";
		expect(await load()).toBe(false);
	});
});
