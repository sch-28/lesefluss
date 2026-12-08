import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_RELEASE } from "~/components/desktop-section";
import { newestDesktopRelease } from "./desktop-release";

const desktopAssets = (v: string) => [
	{ name: `Lesefluss-${v}-x86_64.AppImage` },
	{ name: `lesefluss_${v}_amd64.deb` },
	{ name: `Lesefluss-Setup-${v}.exe` },
	{ name: "app-release.apk" },
];

describe("newestDesktopRelease", () => {
	it("takes the newest release that carries every desktop file", () => {
		expect(
			newestDesktopRelease([
				{ tag_name: "v3.0.4", assets: desktopAssets("3.0.4") },
				{ tag_name: "v3.0.3", assets: desktopAssets("3.0.3") },
			]),
		).toBe("3.0.4");
	});

	it("skips a release whose desktop files are missing, a draft and a prerelease", () => {
		expect(
			newestDesktopRelease([
				{ tag_name: "v3.1.0", assets: [{ name: "app-release.apk" }] },
				{ tag_name: "v3.0.10", assets: desktopAssets("3.0.10").slice(1) },
				{ tag_name: "v3.0.9", draft: true, assets: desktopAssets("3.0.9") },
				{ tag_name: "v3.0.8", prerelease: true, assets: desktopAssets("3.0.8") },
				{ tag_name: "v3.0.3", assets: desktopAssets("3.0.3") },
			]),
		).toBe("3.0.3");
	});

	it("is null for an answer that is not a release list", () => {
		expect(newestDesktopRelease({ message: "API rate limit exceeded" })).toBeNull();
		expect(
			newestDesktopRelease([{ tag_name: "nightly", assets: desktopAssets("nightly") }]),
		).toBeNull();
	});
});

describe("desktopRelease", () => {
	const fetchMock = vi.fn();
	const answer = (version: string) =>
		new Response(JSON.stringify([{ tag_name: `v${version}`, assets: desktopAssets(version) }]));
	const load = async () => (await import("./desktop-release")).desktopRelease;

	beforeEach(() => {
		vi.resetModules();
		vi.useFakeTimers();
		fetchMock.mockReset();
		vi.stubGlobal("fetch", fetchMock);
	});
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("asks GitHub once per ten minutes, and once for calls that overlap", async () => {
		const desktopRelease = await load();
		fetchMock.mockResolvedValue(answer("3.0.4"));
		expect(await Promise.all([desktopRelease(), desktopRelease()])).toEqual(["3.0.4", "3.0.4"]);
		vi.advanceTimersByTime(9 * 60_000);
		expect(await desktopRelease()).toBe("3.0.4");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(2 * 60_000);
		fetchMock.mockResolvedValue(answer("3.0.5"));
		expect(await desktopRelease()).toBe("3.0.5");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("keeps the last version found while GitHub fails, and does not ask again until the cache runs out", async () => {
		const desktopRelease = await load();
		fetchMock.mockResolvedValueOnce(answer("3.0.4"));
		await desktopRelease();
		vi.advanceTimersByTime(11 * 60_000);
		fetchMock.mockResolvedValue(new Response("rate limited", { status: 403 }));
		expect(await desktopRelease()).toBe("3.0.4");
		expect(await desktopRelease()).toBe("3.0.4");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("falls back to the known release when GitHub was never reached", async () => {
		const desktopRelease = await load();
		fetchMock.mockRejectedValue(new Error("offline"));
		expect(await desktopRelease()).toBe(DESKTOP_RELEASE);
	});
});
