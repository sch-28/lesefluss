import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../../..");
const UI_SRC = resolve(__dirname, "../../../../../../packages/ui/src");
// Delete flows are frozen (no further delete work), so its fields keep 32 px.
const ALLOWED = new Set(["components/sync/delete-account.tsx"]);

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sourceFiles(path);
		return path.endsWith(".tsx") && !path.endsWith(".test.tsx") ? [path] : [];
	});
}

const NOT_TEXT = /type="(checkbox|radio|file|hidden|range)"/;
const TALL_ENOUGH = /\b(min-)?h-(1[1-9]|[2-9]\d)\b/;

function unwrappedInputLines(source: string): number[] {
	const lines: number[] = [];
	for (const match of source.matchAll(/<(Input|input)[\s/>]/g)) {
		const before = source.slice(0, match.index);
		const tag = source.slice(match.index, source.indexOf("/>", match.index));
		if (match[1] === "input" && (NOT_TEXT.test(tag) || TALL_ENOUGH.test(tag))) continue;
		if (before.lastIndexOf("<InputHitArea") <= before.lastIndexOf("</InputHitArea>")) {
			lines.push(before.split("\n").length);
		}
	}
	return lines;
}

describe("text inputs on touch", () => {
	it("wraps every short text input in an InputHitArea so a tap lands across 44 px", () => {
		const unwrapped = sourceFiles(SRC)
			.map(
				(path) => [relative(SRC, path), unwrappedInputLines(readFileSync(path, "utf8"))] as const,
			)
			.filter(([path, lines]) => lines.length > 0 && !ALLOWED.has(path))
			.map(([path, lines]) => `${path}:${lines.join(",")}`);
		expect(unwrapped).toEqual([]);
	});
});

/** Lines of an absolutely placed glyph drawn before an InputHitArea in its container without a z-index. */
function buriedGlyphLines(source: string): number[] {
	const lines: number[] = [];
	for (const match of source.matchAll(/<InputHitArea[\s>]/g)) {
		const before = source.slice(0, match.index);
		const start = Math.max(before.lastIndexOf("<div"), before.lastIndexOf("</InputHitArea>"));
		const container = before.slice(start);
		for (const cls of container.matchAll(/className="([^"]*)"/g)) {
			if (/\babsolute\b/.test(cls[1] ?? "") && !/(?:^|\s)z-\d/.test(cls[1] ?? "")) {
				lines.push(source.slice(0, start + (cls.index ?? 0)).split("\n").length);
			}
		}
	}
	return lines;
}

describe("input glyphs on touch", () => {
	// On touch the hit area is positioned, so it paints over an earlier positioned sibling and the
	// input's dark-mode fill washes the glyph out unless the glyph sits above it.
	it("lifts every leading glyph drawn before an InputHitArea above it", () => {
		const buried = [...sourceFiles(SRC), ...sourceFiles(UI_SRC)]
			.map((path) => [path, buriedGlyphLines(readFileSync(path, "utf8"))] as const)
			.filter(([, lines]) => lines.length > 0)
			.map(([path, lines]) => `${relative(SRC, path)}:${lines.join(",")}`);
		expect(buried).toEqual([]);
	});
});
