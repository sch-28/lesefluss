// @vitest-environment node
import { alignTexts, type SyncBook } from "@lesefluss/core";
import { describe, expect, it } from "vitest";
import { keepsEnoughOfCopy, keepsEnoughOfSharedText } from "./book-revisions";

/** Diacritic-heavy prose: compared letter for letter, under half the v1 words survive in v2. */
const TEXTS = {
	vietnamese:
		"Người Việt sống ở đất nước này từ rất lâu đời, họ trồng lúa nước và đánh cá trên những dòng sông lớn.",
	czech:
		"Žluťoučký kůň úpěl ďábelské ódy. Příliš žluťoučký kůň se napil čisté vody z řeky, kterou přešel.",
	polish:
		"Zażółć gęślą jaźń. Pchnąć w tę łódź jeża lub ośm skrzyń fig. Źródło już się łączy z rzeką.",
	turkish:
		"Pijamalı hasta yağız şoföre çabucak güvendi. Öğleden sonra ışığı söndürüp kapıyı açtığında şaşırdı.",
};

const book = (content: string, tokenizerVersion: number) =>
	({ content, tokenizerVersion }) as unknown as SyncBook;

describe("a shared book's revision across tokenizer versions", () => {
	for (const [language, sentence] of Object.entries(TEXTS)) {
		const text = Array.from({ length: 30 }, (_, i) => `${i + 1}. ${sentence}`).join("\n\n");

		it(`admits the upgrade of a ${language} book from tokenizer v1 to v2`, () => {
			const aligned = alignTexts({ text, tokenizerVersion: 1 }, { text, tokenizerVersion: 2 });
			expect(aligned).toMatchObject({ ok: true });
			if (!aligned.ok) return;
			const stored = { content: text, tokenizerVersion: 1 };
			expect(keepsEnoughOfSharedText(aligned.runs, book(text, 2), stored)).toBe(true);
			expect(keepsEnoughOfCopy(stored, book(text, 2))).toBe(true);
		});
	}

	it("still refuses another book in the newer tokenizer", () => {
		const text = TEXTS.vietnamese.repeat(20);
		const other = TEXTS.czech.repeat(20);
		const stored = { content: text, tokenizerVersion: 1 };
		const runs = [{ from: 0, to: 0, length: 400 }];
		expect(keepsEnoughOfSharedText(runs, book(other, 2), stored)).toBe(false);
		expect(keepsEnoughOfCopy(stored, book(other, 2))).toBe(false);
	});

	it("folds only a v2 text against a v1 one, so a v1 revision of a v2 Cyrillic text is still refused", () => {
		const text = "Война и мир, роман Льва Толстого. ".repeat(40);
		const stored = { content: text, tokenizerVersion: 2 };
		const runs = [{ from: 0, to: 0, length: 240 }];
		expect(keepsEnoughOfSharedText(runs, book(text, 1), stored)).toBe(false);
		expect(keepsEnoughOfCopy(stored, book(text, 1))).toBe(false);
	});
});
