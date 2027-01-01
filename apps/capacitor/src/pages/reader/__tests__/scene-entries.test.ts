import { describe, expect, it } from "vitest";
import type { GlossaryEntry } from "@/services/db/schema";
import { entriesInScene, sceneText } from "../scene-entries";

const entry = (label: string) => ({ id: label, label }) as GlossaryEntry;
const found = (text: string, ...labels: string[]) =>
	entriesInScene(text, labels.map(entry)).map((e) => e.label);

describe("entries in a scene", () => {
	it("come in the order of their first mention, once each", () => {
		expect(found("Rose saw Ben. Ben saw Rose and Cleo.", "Cleo", "Ben", "Rose", "Dan")).toEqual([
			"Rose",
			"Ben",
			"Cleo",
		]);
	});

	it("match a capitalised label only where the book capitalises it", () => {
		expect(found("He rose early.", "Rose")).toEqual([]);
		expect(found("The Razor fell.", "razor")).toEqual(["razor"]);
	});

	it("match whole words, and the longer label where two fit", () => {
		expect(found("Anna left.", "Ann")).toEqual([]);
		expect(found("Rose Bennet left.", "Rose", "Rose Bennet")).toEqual(["Rose Bennet"]);
	});
});

describe("the scene's text", () => {
	const text = Array.from({ length: 2000 }, (_, i) => `w${i} `).join("");
	const starts = [...text.matchAll(/w\d+/g)].map((m) => m.index);
	const words = { text, charOf: (word: number) => starts[word] ?? text.length };
	const ends = (visible: { first: number; last: number }, chapterStart = 0) => {
		const all = sceneText(words, visible, chapterStart).trim().split(" ");
		return [all[0], all.at(-1)];
	};

	it("is the words on screen and 500 before them", () => {
		expect(ends({ first: 1000, last: 1100 })).toEqual(["w500", "w1100"]);
		expect(ends({ first: 20, last: 60 })).toEqual(["w0", "w60"]);
	});

	it("does not reach into the chapter before", () => {
		expect(ends({ first: 1000, last: 1100 }, 900)).toEqual(["w900", "w1100"]);
	});
});
