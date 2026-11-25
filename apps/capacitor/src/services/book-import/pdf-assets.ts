import type { PdfAssets } from "@lesefluss/book-import";
import { version } from "pdfjs-dist/package.json";

/**
 * The pdf.js data files the build copies to `pdfjs/<version>/` (vite.config.ts,
 * pdfjsAssets). Absolute, because pdf.js resolves them against nothing.
 */
export function pdfAssetUrls(base = import.meta.env.BASE_URL): PdfAssets {
	const page = globalThis.location?.href;
	if (!page) return {};
	const dir = new URL(`${base}pdfjs/${version}/`, page).href;
	return {
		cMapUrl: `${dir}cmaps/`,
		standardFontDataUrl: `${dir}standard_fonts/`,
		wasmUrl: `${dir}wasm/`,
		iccUrl: `${dir}iccs/`,
	};
}
