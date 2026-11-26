import type React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { click, flush, type Rendered, render } from "../../../test/render";

vi.mock("@/components/sheet-or-dialog", () => ({
	SheetOrDialog: ({
		open,
		title,
		children,
	}: {
		open: boolean;
		title: string;
		children: React.ReactNode;
	}) =>
		open ? (
			<div role="dialog">
				<h2>{title}</h2>
				{children}
			</div>
		) : null,
}));

const upgrade = vi.hoisted(() => ({
	result: null as null | Promise<unknown>,
	stages: [] as string[],
	missing: Promise.resolve(0) as Promise<number>,
	missingContents: Promise.resolve(0) as Promise<number>,
	contents: Promise.resolve({ ok: true, added: 0 }) as Promise<unknown>,
}));
vi.mock("../../../services/book-upgrade", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/book-upgrade")>()),
	reimportBook: vi.fn(async (_id: string, options: { onStage?: (s: string) => void }) => {
		for (const stage of upgrade.stages) options.onStage?.(stage);
		return upgrade.result;
	}),
	retokenizeBook: vi.fn(async (_id: string, options: { onStage?: (s: string) => void }) => {
		for (const stage of upgrade.stages) options.onStage?.(stage);
		return upgrade.result;
	}),
	missingWordsOf: vi.fn(() => upgrade.missing),
	missingContentsOf: vi.fn(() => upgrade.missingContents),
	rebuildContents: vi.fn(() => upgrade.contents),
}));
const stored = vi.hoisted(() => ({
	content: { content: "Sum a + b" } as { content: string } | null,
}));
vi.mock("../../../services/db/queries", () => ({
	queries: { getBookContent: vi.fn(async () => stored.content) },
}));

const labs = new Map<string, string>();
vi.stubGlobal("localStorage", {
	getItem: (k: string) => labs.get(k) ?? null,
	setItem: (k: string, v: string) => labs.set(k, v),
	removeItem: (k: string) => labs.delete(k),
});

const { BookUpgradeCard, offersReimport } = await import("../book-upgrade-card");
const { missingContentsOf, missingWordsOf, rebuildContents, reimportBook, retokenizeBook } =
	await import("../../../services/book-upgrade");

const legacy = makeBook({
	id: "b1",
	fileFormat: "epub",
	filePath: "books/b1.epub",
	importerVersion: 1,
	isCopy: false,
});

// The text loads, then its missing words are counted: two queries in turn.
async function settle() {
	for (let i = 0; i < 3; i++) await flush();
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});
beforeEach(() => {
	labs.clear();
	labs.set("lesefluss:labs-unlocked", "1");
	labs.set("lesefluss:labs-new-reader", "1");
	upgrade.stages = [];
	upgrade.missing = Promise.resolve(0);
	upgrade.missingContents = Promise.resolve(0);
	vi.mocked(reimportBook).mockClear();
	vi.mocked(rebuildContents).mockClear();
	vi.mocked(missingContentsOf).mockClear();
	vi.mocked(retokenizeBook).mockClear();
	vi.mocked(missingWordsOf).mockClear();
});

describe("offersReimport", () => {
	it("offers Upgrade book to the owner of an older import with its original kept", () => {
		expect(offersReimport(legacy)).toBe(true);
		expect(offersReimport({ ...legacy, importerVersion: null })).toBe(true);
	});

	it("never to a shared copy, a book without its original, a current import or with labs off", () => {
		expect(offersReimport({ ...legacy, isCopy: true })).toBe(false);
		expect(offersReimport({ ...legacy, filePath: null })).toBe(false);
		expect(offersReimport({ ...legacy, fileFormat: "txt" })).toBe(false);
		expect(offersReimport({ ...legacy, importerVersion: 2 })).toBe(false);
		labs.delete("lesefluss:labs-new-reader");
		expect(offersReimport(legacy)).toBe(false);
	});
});

describe("BookUpgradeCard", () => {
	const dialog = () => document.querySelector('[role="dialog"]');

	it("says what changes and that older apps lose the book, and cancels without upgrading", async () => {
		view = await render(<BookUpgradeCard book={legacy} />);
		await settle();
		await click(view.getButton("Upgrade book"));

		const text = dialog()?.textContent ?? "";
		expect(text).toContain("Missing text comes back");
		expect(text).toContain("position, highlights and notes stay on their words");
		expect(text).toContain("Older Lesefluss apps (2.x) stop showing this book");
		await click(view.getButton("Cancel"));
		expect(dialog()).toBeNull();
		expect(reimportBook).not.toHaveBeenCalled();
	});

	it("shows the stage while it runs and the words gained when done", async () => {
		let finish: (r: unknown) => void = () => {};
		upgrade.result = new Promise((resolve) => (finish = resolve));
		upgrade.stages = ["matching"];
		view = await render(<BookUpgradeCard book={legacy} />);
		await settle();
		await click(view.getButton("Upgrade book"));
		await click(view.getButton("Upgrade"));

		expect(view.text()).toContain("Matching your words to the new text");
		expect(view.getButton("Cancel").disabled).toBe(true);
		finish({ ok: true, wordsBefore: 100, wordsAfter: 112 });
		await flush();

		expect(dialog()).toBeNull();
		expect(view.text()).toContain("Book upgraded");
		expect(view.text()).toContain("the book now has 12 words more than before");
	});

	it("shows a refusal with its reason and offers only Close", async () => {
		upgrade.result = Promise.resolve({ ok: false, reason: "shared-text" });
		view = await render(<BookUpgradeCard book={legacy} />);
		await settle();
		await click(view.getButton("Upgrade book"));
		await click(view.getButton("Upgrade"));

		expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
			"differs too much from the text your shared copies read",
		);
		expect(view.queryButton("Upgrade")).toBeNull();
		await click(view.getButton("Close"));
		expect(dialog()).toBeNull();
		expect(view.text()).toContain("A better version of this book is available");
	});

	it("keeps the book-detail gap above each of its cards and label-width buttons on desktop", async () => {
		upgrade.result = Promise.resolve({ ok: true, wordsBefore: 100, wordsAfter: 112 });
		const shown = await render(<BookUpgradeCard book={legacy} />);
		view = shown;
		await settle();
		const card = () => shown.container.firstElementChild;
		expect(card()?.className).toContain("mt-4");

		await click(view.getButton("Upgrade book"));
		expect(view.getButton("Cancel").parentElement?.className).toContain("md:pointer-fine:self-end");
		await click(view.getButton("Upgrade"));
		await flush();
		expect(view.text()).toContain("Book upgraded");
		expect(card()?.className).toContain("mt-4");
	});

	it("is not shown to a shared copy", async () => {
		view = await render(<BookUpgradeCard book={{ ...legacy, isCopy: true }} />);
		expect(view.text()).toBe("");
	});

	it("names the missing symbols on the Upgrade card", async () => {
		upgrade.missing = Promise.resolve(7);
		view = await render(<BookUpgradeCard book={legacy} />);
		await settle();
		expect(view.text()).toContain("A better version of this book is available");
		expect(view.text()).toContain("7 words were skipped");
	});
});

describe("BookUpgradeCard without an original", () => {
	const plain = makeBook({ id: "b2", isCopy: false, tokenizerVersion: 1 });
	const dialog = () => document.querySelector('[role="dialog"]');

	it("holds the card's place while it counts, then offers adding the missing symbols", async () => {
		let counted: (n: number) => void = () => {};
		upgrade.missing = new Promise((resolve) => (counted = resolve));
		view = await render(<BookUpgradeCard book={plain} />);
		await settle();
		const reserved = document.querySelector<HTMLElement>('[data-testid="reserved-card"]');
		expect(reserved?.style.height).toBe("172px");

		counted(3);
		await settle();
		expect(document.querySelector('[data-testid="reserved-card"]')).toBeNull();
		expect(view.text()).toContain("Symbols missing");
		expect(view.text()).toContain("3 words were skipped when this book was added");
		expect(retokenizeBook).not.toHaveBeenCalled();
	});

	it("shows nothing for a book without missing words", async () => {
		view = await render(<BookUpgradeCard book={plain} />);
		await settle();
		expect(missingWordsOf).toHaveBeenCalled();
		expect(view.text()).toBe("");
		expect(document.querySelector('[data-testid="reserved-card"]')).toBeNull();
	});

	it("holds no place on a visit whose count this device already knows", async () => {
		labs.set(
			`lesefluss:missing-words:${plain.id}`,
			JSON.stringify({ text: `${plain.contentRev}:${plain.wordCount}:${plain.size}`, missing: 0 }),
		);
		view = await render(<BookUpgradeCard book={plain} />);
		expect(document.querySelector('[data-testid="reserved-card"]')).toBeNull();
		await settle();
		expect(missingWordsOf).not.toHaveBeenCalled();
		expect(view.text()).toBe("");
	});

	it("shows nothing, and holds no place, for a book whose text is not on this device", async () => {
		stored.content = null;
		try {
			view = await render(<BookUpgradeCard book={plain} />);
			await settle();
			expect(missingWordsOf).not.toHaveBeenCalled();
			expect(document.querySelector('[data-testid="reserved-card"]')).toBeNull();
			expect(view.text()).toBe("");
		} finally {
			stored.content = { content: "Sum a + b" };
		}
	});

	it("explains the change, cancels without it, and adds the symbols only on the owner's tap", async () => {
		upgrade.missing = Promise.resolve(3);
		let finish: (r: unknown) => void = () => {};
		upgrade.result = new Promise((resolve) => (finish = resolve));
		upgrade.stages = ["counting"];
		view = await render(<BookUpgradeCard book={plain} />);
		await settle();
		await click(view.getButton("Add missing symbols"));
		const text = dialog()?.textContent ?? "";
		expect(text).toContain("The text stays as it is");
		expect(text).toContain("Older Lesefluss apps (2.x) stop showing this book");
		await click(view.getButton("Cancel"));
		expect(retokenizeBook).not.toHaveBeenCalled();

		await click(view.getButton("Add missing symbols"));
		await click(view.getButton("Add symbols"));
		expect(retokenizeBook).toHaveBeenCalledWith("b2", expect.anything());
		expect(view.text()).toContain("Counting the words again");
		expect(view.getButton("Cancel").disabled).toBe(true);
		finish({ ok: true, missingBefore: 3 });
		await flush();

		expect(dialog()).toBeNull();
		expect(view.text()).toContain("Symbols added");
		expect(view.text()).toContain("Added 3 words back.");
	});

	it("tells an open reader to close the book first", async () => {
		upgrade.missing = Promise.resolve(1);
		upgrade.result = Promise.resolve({ ok: false, reason: "reader-open" });
		view = await render(<BookUpgradeCard book={plain} />);
		await settle();
		expect(view.text()).toContain("1 word was skipped");
		await click(view.getButton("Add missing symbols"));
		await click(view.getButton("Add symbols"));
		expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
			"Close the book in the reader",
		);
	});

	it("is not checked for anyone but the owner, a serial chapter, a version 2 book or with labs off", async () => {
		for (const book of [
			{ ...plain, isCopy: true },
			{ ...plain, seriesId: "s1" },
			{ ...plain, tokenizerVersion: 2 },
		]) {
			view = await render(<BookUpgradeCard book={book} />);
			await settle();
			expect(view.text()).toBe("");
			view.unmount();
		}
		labs.delete("lesefluss:labs-new-reader");
		view = await render(<BookUpgradeCard book={plain} />);
		await settle();
		expect(view.text()).toBe("");
		expect(missingWordsOf).not.toHaveBeenCalled();
	});
});

describe("BookUpgradeCard on a current import whose Contents misses entries (LESE-271)", () => {
	const current = makeBook({
		id: "b3",
		fileFormat: "epub",
		filePath: "books/b3.epub",
		importerVersion: 2,
		tokenizerVersion: 2,
		isCopy: false,
	});
	const dialog = () => document.querySelector('[role="dialog"]');

	it("offers Upgrade book, keeps the text without the 2.x warning, and rebuilds only on the owner's tap", async () => {
		upgrade.missingContents = Promise.resolve(2);
		upgrade.contents = Promise.resolve({ ok: true, added: 2 });
		view = await render(<BookUpgradeCard book={current} />);
		await settle();
		expect(view.text()).toContain("Contents misses 2 entries the original names");

		await click(view.getButton("Upgrade book"));
		const text = dialog()?.textContent ?? "";
		expect(text).toContain(
			"The text, your position, highlights and notes stay exactly as they are",
		);
		expect(text).not.toContain("Older Lesefluss apps (2.x)");
		expect(rebuildContents).not.toHaveBeenCalled();
		await click(view.getButton("Upgrade"));
		await flush();

		expect(rebuildContents).toHaveBeenCalledWith("b3");
		expect(reimportBook).not.toHaveBeenCalled();
		expect(view.text()).toContain("Upgraded: Contents now lists 2 more entries.");
	});

	it("shows nothing when the Contents is complete, and checks no copy or older import", async () => {
		view = await render(<BookUpgradeCard book={current} />);
		await settle();
		expect(missingContentsOf).toHaveBeenCalledWith("b3");
		expect(view.text()).toBe("");
		view.unmount();
		vi.mocked(missingContentsOf).mockClear();
		for (const book of [
			{ ...current, isCopy: true },
			{ ...current, importerVersion: 1 },
		]) {
			view = await render(<BookUpgradeCard book={book} />);
			await settle();
			view.unmount();
		}
		view = undefined;
		expect(missingContentsOf).not.toHaveBeenCalled();
	});
});
