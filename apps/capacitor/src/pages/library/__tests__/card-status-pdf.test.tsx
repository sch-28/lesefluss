import { wordPos } from "@lesefluss/core";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";
import type { CardStatus } from "../card-fields";

vi.mock("../../../services/page-maps/use-pdf-pages", () => ({
	usePdfPages: (book: { fileFormat?: string }) =>
		book.fileFormat === "pdf"
			? { pageCount: 30, pageOf: (word: number) => Math.floor(word / 100) }
			: null,
}));

const { useCardStatus } = await import("../card-fields");

let shown: CardStatus | undefined;
const Probe = ({ book, status }: { book: ReturnType<typeof makeBook>; status: CardStatus }) => {
	shown = useCardStatus(book, status);
	return null;
};

let rendered: Rendered | undefined;
afterEach(() => rendered?.unmount());

async function probe(book: ReturnType<typeof makeBook>, status: CardStatus) {
	rendered = await render(<Probe book={book} status={status} />);
	await act(async () => {});
}

describe("a text PDF read as Pages on its card (LESE-300)", () => {
	const reading: CardStatus = { kind: "reading", progress: 83 };

	it("names its real page, as its book page does", async () => {
		await probe(makeBook({ fileFormat: "pdf", wordPosition: wordPos(1_150) }), reading);
		expect(shown).toEqual({ kind: "reading", progress: 83, pageLabel: "Page 12 of 30" });
	});

	it("leaves other books and a PDF not being read as they are", async () => {
		await probe(makeBook({ fileFormat: "epub", wordPosition: wordPos(1_150) }), reading);
		expect(shown).toBe(reading);
		rendered?.unmount();
		const finished: CardStatus = { kind: "finished" };
		await probe(makeBook({ fileFormat: "pdf" }), finished);
		expect(shown).toBe(finished);
	});
});
