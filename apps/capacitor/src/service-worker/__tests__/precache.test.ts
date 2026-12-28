// @vitest-environment node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import manifest from "../../services/ambience/sounds.json";
import { buildPrecache } from "../precache";

let dist: string;
beforeEach(() => {
	dist = fs.mkdtempSync(path.join(os.tmpdir(), "precache-"));
});
afterEach(() => fs.rmSync(dist, { recursive: true }));

function write(file: string, text = file) {
	fs.mkdirSync(path.dirname(path.join(dist, file)), { recursive: true });
	fs.writeFileSync(path.join(dist, file), text);
}
const PDFJS = "pdfjs/6.5.438/";

it("lists the build but no pdf.js file, no ambient sound and not the worker itself", () => {
	for (const file of [
		"index.html",
		"sw.js",
		"assets/ambience-panel.js",
		`${PDFJS}cmaps/a.bcmap`,
		...manifest.sounds.map(({ file }) => manifest.dir + file),
	]) {
		write(file);
	}
	const { files, lazy } = buildPrecache(dist, "/app/", PDFJS);
	expect(files.map(([url]) => url)).toEqual(["/app/assets/ambience-panel.js", "/app/index.html"]);
	expect(lazy).toEqual([`/app/${PDFJS}`, `/app/${manifest.dir}`]);
});

it("gets a new version when a listed file changes", () => {
	write("index.html", "one");
	const before = buildPrecache(dist, "/app/", PDFJS).version;
	expect(buildPrecache(dist, "/app/", PDFJS).version).toBe(before);
	write("index.html", "two");
	expect(buildPrecache(dist, "/app/", PDFJS).version).not.toBe(before);
});
