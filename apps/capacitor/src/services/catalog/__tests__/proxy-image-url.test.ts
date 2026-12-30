import { beforeEach, describe, expect, it, vi } from "vitest";

const isNativePlatform = vi.hoisted(() => vi.fn(() => false));
vi.mock("@capacitor/core", () => ({ Capacitor: { isNativePlatform } }));

const { CATALOG_URL, proxyImageUrl } = await import("../client");

const RR_COVER = "https://www.royalroadcdn.com/public/covers-full/1-a.jpg?time=1";

beforeEach(() => isNativePlatform.mockReturnValue(false));

describe("proxyImageUrl", () => {
	it.each([
		false,
		true,
	])("loads a web-novel cover from the catalog cover cache (native: %s)", (native) => {
		isNativePlatform.mockReturnValue(native);

		expect(proxyImageUrl(RR_COVER)).toBe(
			`${CATALOG_URL}/covers/web/royalroad?url=${encodeURIComponent(RR_COVER)}`,
		);
		expect(proxyImageUrl("https://cdn.scribblehub.com/images/x.jpg")).toContain(
			"/covers/web/scribblehub?url=",
		);
		expect(proxyImageUrl("https://cdn.wuxiaworld.com/covers/x.jpg")).toContain(
			"/covers/web/wuxiaworld?url=",
		);
	});

	it("proxies other images on the web and loads them directly on native", () => {
		const other = "https://archiveofourown.org/images/x.png";
		expect(proxyImageUrl(other)).toBe(
			`${CATALOG_URL}/proxy/image?url=${encodeURIComponent(other)}`,
		);
		expect(proxyImageUrl("https://evilroyalroadcdn.com/a.jpg")).toContain("/proxy/image?url=");

		isNativePlatform.mockReturnValue(true);
		expect(proxyImageUrl(other)).toBe(other);
	});

	it("passes data, blob and catalog URLs through", () => {
		expect(proxyImageUrl("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
		expect(proxyImageUrl("blob:x")).toBe("blob:x");
		expect(proxyImageUrl(`${CATALOG_URL}/covers/gutenberg/84`)).toBe(
			`${CATALOG_URL}/covers/gutenberg/84`,
		);
		expect(proxyImageUrl(null)).toBeNull();
	});
});
