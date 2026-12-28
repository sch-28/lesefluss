import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ambienceManifest from "../services/ambience/sounds.json";

const hash = (data: string | Buffer) =>
	createHash("sha256").update(data).digest("hex").slice(0, 16);

/**
 * What sw.js reads as `__LESEFLUSS_PRECACHE`: every file of the build with a
 * content revision, but no pdf.js file and no ambient sound. Those are fetched
 * on first use and kept as long as their directory is listed, so each directory
 * name carries a version.
 */
export function buildPrecache(outDir: string, base: string, pdfjsDir: string) {
	const lazyDirs = [pdfjsDir, ambienceManifest.dir];
	const files = fs
		.readdirSync(outDir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => path.join(entry.parentPath, entry.name))
		.filter((file) => file !== path.join(outDir, "sw.js"))
		.filter((file) => !lazyDirs.some((dir) => file.startsWith(path.join(outDir, dir))))
		.sort()
		.map((file) => {
			const url = base + path.relative(outDir, file).split(path.sep).join("/");
			return [url, hash(fs.readFileSync(file))] as const;
		});
	return {
		version: hash(JSON.stringify(files)),
		base,
		files,
		lazy: lazyDirs.map((dir) => `${base}${dir}`),
	};
}
