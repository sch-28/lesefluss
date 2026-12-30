import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PIECE_CANDIDATES, pieceCredit } from "@/services/ambience/pieces";
import { AMBIENCE_SOUNDS } from "@/services/ambience/sounds";

const APP = resolve(__dirname, "../../../..");
const REPO = resolve(APP, "../..");

const read = (path: string) => readFileSync(path, "utf8");
const thirdParty = read(resolve(REPO, "THIRD-PARTY.md"));
const licensesPage = read(resolve(APP, "src/routes/tabs/settings/licenses.tsx"));
const appPackage = JSON.parse(read(resolve(APP, "package.json")));
const gradle = read(resolve(APP, "android/app/build.gradle"));

const npmVersion = (name: string) =>
	String(appPackage.dependencies?.[name] ?? "").replace(/^[\^~]/, "") || undefined;
const gradleVersion = (coordinate: string) =>
	gradle.match(new RegExp(`implementation '${coordinate.replace(/\./g, "\\.")}:([^']+)'`))?.[1];

/** Every library the page view (LESE-262, LESE-263, LESE-264) added to the shipped app. */
const PAGE_VIEW_LIBRARIES = [
	{ name: "pdfjs-dist", version: npmVersion("pdfjs-dist"), notice: "PDF.js" },
	{ name: "@noble/hashes", version: npmVersion("@noble/hashes"), notice: "noble-hashes" },
	{ name: "@cantoo/pdf-lib", version: npmVersion("@cantoo/pdf-lib"), notice: "pdf-lib" },
	{ name: "@pdf-lib/fontkit", version: npmVersion("@pdf-lib/fontkit"), notice: "fontkit" },
	{
		name: "me.zhanghai.android.libarchive:library",
		version: gradleVersion("me.zhanghai.android.libarchive:library"),
		notice: "libarchive-android",
	},
];

describe("open source licences (LESE-264.8)", () => {
	it.each(
		PAGE_VIEW_LIBRARIES,
	)("$name is a dependency, in THIRD-PARTY.md at that version and on the licences page", ({
		name,
		version,
		notice,
	}) => {
		expect(version, `${name} is no longer a dependency`).toBeDefined();
		expect(thirdParty).toContain(`\`${name}\` ${version}`);
		expect(licensesPage).toContain(`title: "${notice}`);
	});

	it("every library libarchive-android bundles is on the licences page", () => {
		const table = thirdParty.split("## libarchive-android")[1].split("\n## ")[0];
		const bundled = [...table.matchAll(/^\| ([^|]+?) \| [\d.]+ \|/gm)].map((m) => m[1]);
		expect(bundled.length).toBeGreaterThan(0);
		for (const title of bundled) expect(licensesPage).toContain(`title: "${title}"`);
	});

	it("the MOBI/AZW3 reader is the app's own code, with no library to list (LESE-293.3)", () => {
		const dir = resolve(REPO, "packages/book-import/src/parsers/mobi");
		const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			const sources = [...read(resolve(dir, file)).matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
			for (const source of sources) expect(source, file).toMatch(/^(\.|@lesefluss\/)/);
		}
	});

	it("every ambient recording is in THIRD-PARTY.md, and Ambie's notice is on the page (LESE-431.1)", () => {
		const table = thirdParty.split("## Ambient sounds")[1].split("\n## ")[0];
		for (const { id, source } of AMBIENCE_SOUNDS) {
			expect(table, id).toContain(source.page);
			expect(table, id).toContain(`${source.author} | ${source.licence}`);
		}
		expect(licensesPage).toContain("AMBIENCE_SOUNDS.map(");
		expect(licensesPage).toContain('title: "Ambie');
		expect(read(resolve(APP, "src/assets/licenses/ambie-LICENSE.txt"))).toContain("Jenius Apps");
	});

	it.each(
		PIECE_CANDIDATES,
	)("the piano recording $id is credited in full in THIRD-PARTY.md and on the page (LESE-435.2)", (piece) => {
		const { composer, title, performer, publisher, page, licence, licenceUrl, changes } = piece;
		const section = thirdParty.split("## Piano recordings")[1].split("\n## ")[0];
		const entry = section.split("\n- ").find((text) => text.startsWith(`\`${piece.id}\``)) ?? "";
		const required = { composer, title, performer, page, licence, licenceUrl, changes };
		for (const [key, value] of Object.entries(required)) {
			expect(value, key).toBeTruthy();
			expect(entry.replace(/\s+/g, " "), key).toContain(value);
			expect(pieceCredit(piece), key).toContain(value);
		}
		if (publisher) {
			expect(entry).toContain(publisher);
			expect(pieceCredit(piece)).toContain(publisher);
		}
		expect(licensesPage).toContain('title: "Piano recordings"');
		expect(licensesPage).toContain("PIANO_PIECES.map(pieceCredit)");
	});

	it("the repo's own licence fields name the AGPL like LICENSE does", () => {
		expect(read(resolve(REPO, "LICENSE"))).toContain("GNU AFFERO GENERAL PUBLIC LICENSE");
		expect(JSON.parse(read(resolve(REPO, "package.json"))).license).toBe("AGPL-3.0-only");
		expect(appPackage.license).toBe("AGPL-3.0-only");
	});
});
