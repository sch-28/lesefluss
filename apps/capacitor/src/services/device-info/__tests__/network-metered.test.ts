import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
	platform: "android",
	isMetered: (async () => ({ metered: true })) as () => Promise<{ metered: boolean }>,
}));
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => native.platform },
	registerPlugin: () => ({ isMetered: () => native.isMetered() }),
}));

describe("isNetworkMetered (LESE-421.2)", () => {
	beforeEach(() => {
		native.platform = "android";
	});
	const load = async () => (await import("../index")).isNetworkMetered();

	it("takes Android's answer, so a phone hotspot counts as metered", async () => {
		native.isMetered = async () => ({ metered: true });
		expect(await load()).toBe(true);
		native.isMetered = async () => ({ metered: false });
		expect(await load()).toBe(false);
	});

	it("is false off Android and on a shell without the method", async () => {
		native.isMetered = async () => {
			throw new Error("not implemented");
		};
		expect(await load()).toBe(false);
		native.platform = "web";
		native.isMetered = async () => ({ metered: true });
		expect(await load()).toBe(false);
	});
});
