// @vitest-environment node
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const src = resolve(import.meta.dirname, "../..");
const bookImport = resolve(src, "../../../packages/book-import");
const exportsMap: Record<string, string> = JSON.parse(
	readFileSync(join(bookImport, "package.json"), "utf8"),
).exports;

/** Value imports only: a type import and an `import()` never put a module in the importer's chunk. */
const staticSpecifiers = (source: string) =>
	[...source.matchAll(/^(?:import|export)\s(?!type\b)[^"';]*?from\s*["']([^"']+)["']/gm)].map(
		(m) => m[1],
	);

function resolveImport(from: string, spec: string): string | null {
	if (spec === "@lesefluss/book-import" || spec.startsWith("@lesefluss/book-import/")) {
		const target = exportsMap[`.${spec.slice("@lesefluss/book-import".length)}`];
		if (!target) throw new Error(`${relative(src, from)}: ${spec} is not exported`);
		return join(bookImport, target);
	}
	const base = spec.startsWith("@/")
		? join(src, spec.slice(2))
		: spec.startsWith(".")
			? resolve(dirname(from), spec)
			: null;
	if (!base) return null;
	for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
		if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
	}
	if (/\.(css|svg|png|json)$/.test(spec)) return null;
	throw new Error(`${relative(src, from)}: cannot resolve ${spec}`);
}

function staticGraph(entry: string): Set<string> {
	const seen = new Set<string>();
	const walk = (file: string) => {
		if (seen.has(file)) return;
		seen.add(file);
		for (const spec of staticSpecifiers(readFileSync(file, "utf8"))) {
			const target = resolveImport(file, spec);
			if (target) walk(target);
		}
	};
	walk(entry);
	return seen;
}

/** The new importer and the chapter styling: loaded only on a labs path, by `import()`. */
const LAZY = [
	join(bookImport, "src/convert/chapter.ts"),
	join(bookImport, "src/convert/convert.ts"),
	join(bookImport, "src/convert/document.ts"),
	join(bookImport, "src/convert/assemble.ts"),
	join(bookImport, "src/parsers/article-format.ts"),
	join(bookImport, "src/parsers/html-format.ts"),
	join(bookImport, "src/parsers/epub-format.ts"),
	join(src, "services/serial-scrapers/chapter-markup.ts"),
];

describe("the book-format converter stays off the default path", () => {
	it.each([
		["the book-import barrel", join(bookImport, "src/index.ts")],
		["the import pipeline", join(src, "services/book-import/pipeline.ts")],
		["the serial chapter commit", join(src, "services/serial-scrapers/commit.ts")],
	])("%s imports no converter module statically", (_, entry) => {
		const reached = staticGraph(entry);
		expect(LAZY.filter((file) => reached.has(file)).map((file) => relative(src, file))).toEqual([]);
	});

	it("sees a converter a module imports statically", () => {
		expect(staticGraph(join(src, "services/serial-scrapers/chapter-markup.ts"))).toContain(
			join(bookImport, "src/convert/chapter.ts"),
		);
	});
});
