import { version } from "pdfjs-dist/package.json";
import { describe, expect, it } from "vitest";
import { pdfAssetUrls } from "../pdf-assets";

describe("pdfAssetUrls", () => {
	it("points pdf.js at absolute, versioned files under the app base", () => {
		const urls = pdfAssetUrls("/app/");
		const dir = `${window.location.origin}/app/pdfjs/${version}/`;
		expect(urls).toEqual({
			cMapUrl: `${dir}cmaps/`,
			standardFontDataUrl: `${dir}standard_fonts/`,
			wasmUrl: `${dir}wasm/`,
			iccUrl: `${dir}iccs/`,
		});
	});
});
