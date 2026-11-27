import { describe, expect, it, vi } from "vitest";

vi.mock("../../../../services/db/hooks", () => ({ queryHooks: {} }));

import type { TopBook } from "../../../../services/db/queries/stats";
import { describeWork } from "../top-books";

const book = (overrides: Partial<TopBook>): TopBook => ({
	workId: "b",
	isSeries: false,
	title: "T",
	author: null,
	durationMs: 0,
	wordCount: 100_000,
	wordPosition: 50_000,
	positionUnit: "word",
	coverImage: null,
	...overrides,
});

describe("describeWork", () => {
	it("names a page book by its own pages, never an estimate from words", () => {
		expect(
			describeWork(book({ positionUnit: "page", wordCount: 200_000, wordPosition: 100_000 })),
		).toBe("200 pages · 50% read");
	});

	it("estimates a word book's pages from its words", () => {
		expect(describeWork(book({}))).toMatch(/^400 pages · 50% read$/);
	});
});
