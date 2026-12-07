import { pairLink, parsePairInput } from "@lesefluss/core/pairing";
import { describe, expect, it } from "vitest";
import { acceptedPairOrigins, pairLinkOrigin } from "../link-origin";

const code = { sid: "ABCDEFGH", secret: "JKLMNPQRSTUVWXYZ" };

describe("pair link origin", () => {
	it("is the configured sync server's origin", () => {
		expect(pairLinkOrigin("https://app.lesefluss.dev/")).toBe("https://app.lesefluss.dev");
		expect(pairLink(code, pairLinkOrigin("https://app.lesefluss.dev"))).toBe(
			"https://app.lesefluss.dev/pair#ABCDEFGH.JKLMNPQRSTUVWXYZ",
		);
	});

	it("keeps lesefluss.app for a production build, so App Links open the app", () => {
		expect(pairLinkOrigin("https://lesefluss.app")).toBe("https://lesefluss.app");
		expect(acceptedPairOrigins("https://lesefluss.app")).toEqual(["https://lesefluss.app"]);
	});

	it("falls back to lesefluss.app for a broken sync URL", () => {
		expect(pairLinkOrigin("not a url")).toBe("https://lesefluss.app");
	});

	it("accepts a pasted link from this build's server and from a release device", () => {
		const origins = acceptedPairOrigins("https://app.lesefluss.dev");
		expect(parsePairInput(pairLink(code, "https://app.lesefluss.dev"), origins)).toEqual(code);
		expect(parsePairInput(pairLink(code), origins)).toEqual(code);
		expect(parsePairInput(pairLink(code, "https://evil.example"), origins)).toBeNull();
	});
});
