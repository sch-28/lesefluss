import { describe, expect, it, vi } from "vitest";
import { isAnalyticsOff, takeFragment } from "./secret-fragment";
import { appPairIntentUrl } from "./store-links";

describe("secret fragments (LESE-364)", () => {
	it("keeps analytics off the pair page and the app sign-in hand-over only", () => {
		expect(isAnalyticsOff(["__root__", "/pair"])).toBe(true);
		expect(isAnalyticsOff(["__root__", "/auth/app-callback"])).toBe(true);
		expect(isAnalyticsOff(["__root__", "/pair/x"])).toBe(false);
		expect(isAnalyticsOff(["__root__", "/"])).toBe(false);
	});

	it("takes the pair code out of the URL and history before handing it to the app", () => {
		const location = { hash: "#ABCDEFGH.QRSTVWXYZ2345678", pathname: "/pair" };
		const replaceState = vi.fn((_s: unknown, _t: string, url: string) => {
			location.hash = new URL(url, "https://lesefluss.app").hash;
		});
		const fragment = takeFragment(location, { replaceState });
		expect(replaceState).toHaveBeenCalledWith(null, "", "/pair");
		expect(location.hash).toBe("");
		expect(appPairIntentUrl(fragment)).toContain("S.code=ABCDEFGH.QRSTVWXYZ2345678");
	});

	it("leaves a URL without a fragment alone", () => {
		const replaceState = vi.fn();
		expect(takeFragment({ hash: "", pathname: "/pair" }, { replaceState })).toBe("");
		expect(replaceState).not.toHaveBeenCalled();
	});
});
