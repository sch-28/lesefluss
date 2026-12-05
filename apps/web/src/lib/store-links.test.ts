import { describe, expect, it } from "vitest";
import {
	appAuthCallbackIntentUrl,
	appInviteIntentUrl,
	appPairIntentUrl,
	PLAY_STORE_URL,
} from "./store-links";

describe("appInviteIntentUrl", () => {
	it("targets the app's claimed invite path and falls back to the Play Store", () => {
		const url = appInviteIntentUrl("abc_DEF-123");
		expect(url).toBe(
			`intent://lesefluss.app/invite/abc_DEF-123#Intent;scheme=https;package=app.lesefluss;S.browser_fallback_url=${encodeURIComponent(PLAY_STORE_URL)};end`,
		);
	});

	it("cannot break out of the intent with a crafted token", () => {
		expect(appInviteIntentUrl("x#Intent;package=evil;end")).not.toContain("package=evil");
	});
});

describe("appAuthCallbackIntentUrl (LESE-272)", () => {
	it("hands code and state only to the Lesefluss package, on the claimed callback path", () => {
		const url = appAuthCallbackIntentUrl(new URLSearchParams({ code: "c+1", state: "s" }));
		expect(url).toBe(
			`intent://lesefluss.app/auth/app-callback?code=c%2B1&state=s#Intent;scheme=https;package=app.lesefluss;S.browser_fallback_url=${encodeURIComponent(PLAY_STORE_URL)};end`,
		);
	});

	it("cannot break out of the intent with crafted params", () => {
		const url = appAuthCallbackIntentUrl(
			new URLSearchParams({
				code: "x#Intent;package=evil;end",
				state: ";S.browser_fallback_url=evil",
			}),
		);
		expect(url).not.toContain("package=evil");
		expect(url.match(/#Intent;/g)).toHaveLength(1);
		expect(url).toContain(";package=app.lesefluss;");
	});
});

describe("appPairIntentUrl (LESE-364)", () => {
	it("carries the code in an extra for the Lesefluss package only", () => {
		expect(appPairIntentUrl("#ABCDEFGH.JKLMNPQRSTUVWXYZ")).toBe(
			`intent://lesefluss.app/pair#Intent;scheme=https;package=app.lesefluss;S.code=ABCDEFGH.JKLMNPQRSTUVWXYZ;S.browser_fallback_url=${encodeURIComponent(PLAY_STORE_URL)};end`,
		);
	});

	it("refuses anything but a pair code, so nothing can break out of the intent", () => {
		expect(appPairIntentUrl("#ABCDEFGH.JKLMNPQRSTUVWXYZ;package=evil")).toBeNull();
		expect(appPairIntentUrl("#short.code")).toBeNull();
		expect(appPairIntentUrl("")).toBeNull();
	});
});
