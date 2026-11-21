import type { BookMarkup, MarkType } from "@lesefluss/core";
import {
	type CharLoss,
	charLoss,
	markCounts,
	missingRuns,
	type RunExpectation,
	rubyLoss,
	type WordMismatch,
	wordBoundaries,
} from "./metrics";
import { referenceOfEpub } from "./reference";

export interface FidelityReport {
	name: string;
	chars: CharLoss;
	words: { total: number; mismatches: WordMismatch[] };
	rubyLost: string[];
	runsChecked: number;
	runsMissing: string[];
	marks: Partial<Record<MarkType, number>>;
}

/** Hold one imported EPUB against its own source files. */
export async function checkFidelity(
	name: string,
	epub: ArrayBuffer | Uint8Array,
	converted: { content: string; markup?: BookMarkup | null },
	expectations: RunExpectation[] = [],
	parser?: DOMParser,
): Promise<FidelityReport> {
	const ref = await referenceOfEpub(epub, parser);
	return {
		name,
		chars: charLoss(ref, converted.content),
		words: wordBoundaries(ref, converted.content),
		rubyLost: rubyLoss(ref, converted.markup),
		runsChecked: expectations.length,
		runsMissing: missingRuns(expectations, converted.content, converted.markup),
		marks: markCounts(converted.markup),
	};
}

/** One line per problem, each naming the fixture and the place; empty when the import is faithful. */
export function fidelityFailures(report: FidelityReport): string[] {
	const lines: string[] = [];
	const at = (p: { section: string; near: string }) =>
		`${p.section ? `${p.section} ` : ""}near "${p.near}"`;
	for (const s of report.chars.samples)
		lines.push(`${report.name}: lost "${s.text.replace(/\s+/g, " ").trim()}" in ${at(s)}`);
	if (report.chars.lost > 0 && report.chars.samples.length === 0)
		lines.push(`${report.name}: lost ${report.chars.lost} characters`);
	for (const m of report.words.mismatches)
		lines.push(
			`${report.name}: word boundary ${m.kind}, expected [${m.expected.join(" | ")}] got [${m.got.join(" | ")}] in ${at(m)}`,
		);
	for (const r of report.rubyLost) lines.push(`${report.name}: lost ruby annotation "${r}"`);
	for (const r of report.runsMissing) lines.push(`${report.name}: ${r}`);
	return lines;
}
