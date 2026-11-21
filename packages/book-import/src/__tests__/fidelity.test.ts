// happy-dom, unlike a browser, loads stylesheets, scripts and frames named in a DOMParser document.
// @vitest-environment-options {"settings":{"disableCSSFileLoading":true,"disableJavaScriptFileLoading":true,"disableIframePageLoading":true}}
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { checkFidelity, fidelityFailures } from "../fidelity/check";
import {
	BLOCK_COVERAGE,
	type FidelityFixture,
	MARK_COVERAGE,
	SYNTHETIC_FIXTURES,
	standardEbooksFixtures,
} from "../fidelity/fixtures";
import { charLoss, missingRuns, wordBoundaries } from "../fidelity/metrics";
import type { Reference } from "../fidelity/reference";
import { epubFormatParser } from "../parsers/epub-format";
import { buildEpub } from "../test-fixtures/build-epub";
import type { BookPayload } from "../types";

const FIXTURE_DIR = join(import.meta.dirname, "../../fixtures");
const read = (path: string) => readFileSync(join(FIXTURE_DIR, path), "utf8");
const FIXTURES: FidelityFixture[] = [...SYNTHETIC_FIXTURES, ...standardEbooksFixtures(read)];

const imported = new Map<string, Promise<{ bytes: ArrayBuffer; payload: BookPayload }>>();
function importFixture(fixture: FidelityFixture) {
	let run = imported.get(fixture.name);
	if (!run) {
		run = buildEpub(fixture.epub).then(async (bytes) => ({
			bytes,
			payload: await epubFormatParser.parse({
				kind: "bytes",
				bytes,
				fileName: `${fixture.name}.epub`,
			}),
		}));
		imported.set(fixture.name, run);
	}
	return run;
}

describe("format fidelity", () => {
	it.each(
		FIXTURES.map((f) => [f.name, f] as const),
	)("%s: no lost character, word boundary, ruby or styled run", async (_name, fixture) => {
		const { bytes, payload } = await importFixture(fixture);
		const declared = fixture.expect.filter((e) => !e.computedOnly);
		const report = await checkFidelity(fixture.name, bytes, payload, declared);
		expect(report.chars.total).toBeGreaterThan(0);
		expect(fidelityFailures(report)).toEqual([]);
	});

	it("every block kind and mark type of the format comes out of its fixture", async () => {
		const byName = new Map(FIXTURES.map((f) => [f.name, f]));
		const problems: string[] = [];
		const kindsOf = async (name: string) => {
			const fixture = byName.get(name);
			if (!fixture) return null;
			const { payload } = await importFixture(fixture);
			const kinds = new Set<string>();
			const visit = (blocks: NonNullable<BookPayload["markup"]>["blocks"]) => {
				for (const b of blocks) {
					kinds.add(b.kind);
					if (b.children) visit(b.children);
				}
			};
			visit(payload.markup?.blocks ?? []);
			return { kinds, types: new Set(payload.markup?.marks.map((m) => m.type)) };
		};
		for (const [kind, entry] of Object.entries(BLOCK_COVERAGE)) {
			const name = typeof entry === "string" ? entry : entry.fixture;
			const got = await kindsOf(name);
			if (!got) problems.push(`block ${kind}: no fixture named ${name}`);
			else if (typeof entry === "string" && !got.kinds.has(kind))
				problems.push(`block ${kind}: fixture ${name} produced none`);
			else if (typeof entry !== "string" && got.kinds.has(kind))
				problems.push(`block ${kind}: now produced by ${name}, drop its notProduced note`);
		}
		for (const [type, name] of Object.entries(MARK_COVERAGE)) {
			const got = await kindsOf(name);
			if (!got) problems.push(`mark ${type}: no fixture named ${name}`);
			else if (!got.types.has(type as never))
				problems.push(`mark ${type}: fixture ${name} produced none`);
		}
		expect(problems).toEqual([]);
	});

	it("every checked-in fixture file is named in SOURCES.md and every fixture has a redistributable licence", () => {
		const sources = read("SOURCES.md");
		const files: string[] = [];
		const walk = (dir: string) => {
			for (const entry of readdirSync(dir)) {
				const path = join(dir, entry);
				if (statSync(path).isDirectory()) walk(path);
				else files.push(relative(FIXTURE_DIR, path));
			}
		};
		walk(FIXTURE_DIR);
		const unnamed = files.filter((f) => f !== "SOURCES.md" && !sources.includes(`\`${f}\``));
		expect(unnamed).toEqual([]);
		for (const f of FIXTURES) {
			expect(["synthetic", "CC0-1.0"], f.name).toContain(f.source.licence);
			expect(f.source.origin, f.name).not.toBe("");
		}
	});
});

describe("fidelity metrics catch a broken import", () => {
	it("fails a real fixture import that lost a word, a block break and a styled run, naming fixture and place", async () => {
		const fixture = SYNTHETIC_FIXTURES.find((f) => f.name === "line-breaks-and-blocks");
		if (!fixture) throw new Error("fixture missing");
		const { bytes, payload } = await importFixture(fixture);
		const broken = {
			content: payload.content.replace("apple", "").replace("alpha\n\nbeta", "alphabeta"),
			markup: payload.markup && { ...payload.markup, blocks: [] },
		};
		const failures = fidelityFailures(
			await checkFidelity(fixture.name, bytes, broken, fixture.expect),
		);
		expect(failures).toEqual(
			expect.arrayContaining([
				expect.stringMatching(
					/^line-breaks-and-blocks: lost "apple" in OEBPS\/text\/c1\.xhtml near/,
				),
				expect.stringMatching(
					/^line-breaks-and-blocks: word boundary glued, expected \[alpha \| beta\] got \[alphabeta\]/,
				),
				expect.stringMatching(/^line-breaks-and-blocks: block definitionTerm on "Term"/),
			]),
		);
	});

	const ref = (text: string): Reference => ({
		text,
		ruby: [],
		sections: [{ start: 0, href: "text/c1.xhtml" }],
	});

	it("names a lost word and its place", () => {
		const loss = charLoss(ref("\nThe quick brown fox\n"), "The quick fox");
		expect(loss.lost).toBe(5);
		expect(loss.samples[0]).toMatchObject({ section: "text/c1.xhtml", text: "brown" });
	});

	it("counts a lost space as a glued word, not as a kept character", () => {
		const r = ref("\nfirst\nsecond\n");
		expect(charLoss(r, "firstsecond").lost).toBe(0);
		expect(wordBoundaries(r, "firstsecond").mismatches).toEqual([
			expect.objectContaining({
				kind: "glued",
				expected: ["first", "second"],
				got: ["firstsecond"],
			}),
		]);
		expect(wordBoundaries(ref("\nsomething\n"), "some thing").mismatches[0]?.kind).toBe("split");
	});

	it("reports a styled run the markup lost, from the fixture's expectation and not the converter", () => {
		const text = "A quiet word.";
		const expectation = [{ text: "quiet", mark: "em" as const }];
		const markup = {
			formatVersion: 1,
			blocks: [],
			marks: [],
			headings: [],
			chapters: [],
			imageAnchors: [],
			pageBreaks: [],
		} as unknown as NonNullable<BookPayload["markup"]>;
		expect(missingRuns(expectation, text, markup)).toEqual([
			'mark em on "quiet" at offset 2 near "A quiet word."',
		]);
		const kept = { ...markup, marks: [{ type: "em", start: 2, end: 7 }] } as typeof markup;
		expect(missingRuns(expectation, text, kept)).toEqual([]);
	});
});
