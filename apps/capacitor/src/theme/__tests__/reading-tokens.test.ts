import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(__dirname, path), "utf8");
const variables = read("../variables.css");
const eink = read("../eink.css");

/** Every custom property the rules with exactly this selector declare, later rules winning. */
function declared(css: string, selector: string): Record<string, string> {
	const values: Record<string, string> = {};
	const opener = new RegExp(`(^|\\n)${selector.replace(/\./g, "\\.")} \\{`, "g");
	for (const match of css.matchAll(opener)) {
		const start = (match.index ?? 0) + match[0].length;
		const body = css.slice(start, css.indexOf("}", start));
		for (const [, name, value] of body.matchAll(/(--[\w-]+):\s*([^;]+);/g)) values[name] = value;
	}
	return values;
}

const READING = [
	"--reading-text",
	"--reading-heading",
	"--reading-muted",
	"--progress-track",
	"--progress-fill",
];

function reading(...layers: Record<string, string>[]): Record<string, string> {
	const merged = Object.assign({}, ...layers);
	return Object.fromEntries(READING.map((name) => [name, merged[name]]));
}

const light = declared(variables, ":root");

/** The values the reader painted before they became tokens (LESE-298.5): no theme may look different. */
describe("reading tokens keep each theme's reader colours", () => {
	it.each([
		["light", reading(light), ["#111111", "#111111", "#555555", "#e0e0e0", "#000000"]],
		[
			"dark",
			reading(light, declared(variables, ".dark")),
			["#e4e4e4", "#f0f0f0", "#888888", "#333333", "#d0d0d0"],
		],
		[
			"sepia",
			reading(light, declared(variables, ".theme-sepia")),
			["#3a2e1e", "#2d2112", "#4f3f28", "#a38e5f", "#7a5f3d"],
		],
		[
			"high contrast",
			reading(light, declared(variables, ".dark"), declared(variables, ".dark.high-contrast")),
			["#ffffff", "#ffffff", "#c8c8c8", "#4d4d4d", "#ffffff"],
		],
		[
			"e-ink",
			reading(light, declared(eink, "html.eink")),
			["#000000", "#000000", "#000000", "#d9d9d9", "#000000"],
		],
	])("%s", (_, tokens, expected) => {
		expect(tokens).toEqual(Object.fromEntries(READING.map((name, i) => [name, expected[i]])));
	});

	it("keeps the goal ring's track at its old colour in every theme", () => {
		expect(light["--goal-track"]).toBe("#e0e0e0");
		for (const selector of [".dark", ".theme-sepia", ".dark.high-contrast"])
			expect(declared(variables, selector)["--goal-track"], selector).toBeUndefined();
		expect(declared(eink, "html.eink")["--goal-track"]).toBeUndefined();
	});
});

describe("the reader takes no theme class of its own", () => {
	it.each([
		["monochrome.css", read("../monochrome.css")],
		["reader.css", read("../../reader/dom/reader.css")],
		["eink.css", eink],
	])("%s", (_, css) => {
		expect(css).not.toMatch(/reader-theme-|--reader-(text|heading|bg|progress-[a-z]+)(?![\w-])/);
	});
});

describe("e-ink and the default-colour rows", () => {
	it("gives .theme-safe rows the e-ink palette, not the coloured defaults (LESE-298.4 d-2)", () => {
		const rule = eink.match(/(^|\n)([^{}/]*)\{[^}]*--background:\s*#ffffff;/);
		const selectors = rule?.[2].split(",").map((s) => s.trim());
		expect(selectors).toEqual(expect.arrayContaining(["html.eink", "html.eink .theme-safe"]));
	});
});
