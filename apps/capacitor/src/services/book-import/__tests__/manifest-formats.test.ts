import fs from "node:fs";
import path from "node:path";
import {
	ANDROID_ONLY_FILE_EXTENSIONS,
	ANDROID_ONLY_FILE_MIME_TYPES,
	BOOK_FILE_EXTENSIONS,
	BOOK_FILE_MIME_TYPES,
	bookFileAccept,
	GENERIC_COMIC_MIME_TYPES,
	GENERIC_RAR_MIME_TYPES,
} from "@lesefluss/book-import";
import { PAGE_FILE_CAPS } from "@lesefluss/core";
import { describe, expect, it } from "vitest";

const ANDROID = path.resolve(__dirname, "../../../../android/app/src/main");
const manifest = fs.readFileSync(path.join(ANDROID, "AndroidManifest.xml"), "utf8");
const sharePlugin = fs.readFileSync(
	path.join(ANDROID, "java/app/lesefluss/ShareIntentPlugin.java"),
	"utf8",
);

/** The <data> values of each intent filter that has `action`. */
function filtersWith(action: string): { mimes: Set<string>; patterns: Set<string> }[] {
	return [...manifest.matchAll(/<intent-filter[^>]*>([\s\S]*?)<\/intent-filter>/g)]
		.map((m) => m[1] ?? "")
		.filter((body) => body.includes(`android:name="android.intent.action.${action}"`))
		.map((body) => ({
			mimes: new Set([...body.matchAll(/android:mimeType="([^"]+)"/g)].map((m) => m[1] ?? "")),
			patterns: new Set(
				[...body.matchAll(/android:pathPattern="([^"]+)"/g)].map((m) => m[1] ?? ""),
			),
		}));
}

const formatMimes = Object.values(BOOK_FILE_MIME_TYPES).flat();
const androidMimes = [...formatMimes, ...ANDROID_ONLY_FILE_MIME_TYPES];
const androidExtensions = [...BOOK_FILE_EXTENSIONS, ...ANDROID_ONLY_FILE_EXTENSIONS];

describe("import formats against the Android manifest", () => {
	it("shares every format, singly and several at once, a comic sent as a zip or rar included", () => {
		for (const action of ["SEND", "SEND_MULTIPLE"]) {
			const mimes = new Set(filtersWith(action).flatMap((f) => [...f.mimes]));
			for (const mime of [
				...androidMimes,
				...GENERIC_COMIC_MIME_TYPES,
				...GENERIC_RAR_MIME_TYPES,
			]) {
				expect(mimes, `${action} ${mime}`).toContain(mime);
			}
		}
	});

	it("opens every format by its MIME type", () => {
		const mimes = new Set(filtersWith("VIEW").flatMap((f) => [...f.mimes]));
		for (const mime of androidMimes) expect(mimes, mime).toContain(mime);
	});

	it("opens every extension by name, with up to three more dots in the name", () => {
		const patterns = new Set(filtersWith("VIEW").flatMap((f) => [...f.patterns]));
		for (const ext of androidExtensions) {
			for (let dots = 0; dots < 4; dots++) {
				expect(patterns).toContain(`.*${"\\\\..*".repeat(dots)}\\\\.${ext}`);
			}
		}
	});

	it("copies shared files up to the largest import cap, no further", () => {
		const largest = Math.max(...Object.values(PAGE_FILE_CAPS));
		const [, expr] = sharePlugin.match(/MAX_FILE_BYTES = ([^;]+);/) ?? [];
		const value = (expr ?? "")
			.replace(/L/g, "")
			.split("*")
			.map(Number)
			.reduce((a, b) => a * b, 1);
		expect(value).toBe(largest);
	});
});

describe("import formats against the web manifest's file handlers", () => {
	it("accepts every extension under every MIME type of its format", () => {
		const accept = bookFileAccept();
		for (const ext of BOOK_FILE_EXTENSIONS) {
			expect(Object.values(accept).flat(), ext).toContain(`.${ext}`);
		}
		expect(Object.keys(accept).sort()).toEqual([...formatMimes].sort());
		expect(accept["application/x-cbz"]).toEqual([".cbz"]);
		expect(accept["text/html"]).toEqual([".html", ".htm"]);
	});

	it("leaves the Android-only CBR out until the web converts one (LESE-263.9)", () => {
		const accept = bookFileAccept();
		for (const mime of ANDROID_ONLY_FILE_MIME_TYPES) expect(accept).not.toHaveProperty(mime);
		for (const ext of ANDROID_ONLY_FILE_EXTENSIONS) {
			expect(BOOK_FILE_EXTENSIONS).not.toContain(ext);
			expect(Object.values(accept).flat()).not.toContain(`.${ext}`);
		}
	});
});
