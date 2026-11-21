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
}));
vi.mock("../../../services/book-upgrade", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../services/book-upgrade")>()),
	reimportBook: vi.fn(async (_id: string, options: { onStage?: (s: string) => void }) => {
		for (const stage of upgrade.stages) options.onStage?.(stage);
		return upgrade.result;
	}),
}));

const labs = new Map<string, string>();
vi.stubGlobal("localStorage", {
	getItem: (k: string) => labs.get(k) ?? null,
	setItem: (k: string, v: string) => labs.set(k, v),
	removeItem: (k: string) => labs.delete(k),
});

const { BookUpgradeCard, offersReimport } = await import("../book-upgrade-card");
const { reimportBook } = await import("../../../services/book-upgrade");

const legacy = makeBook({
	id: "b1",
	fileFormat: "epub",
	filePath: "books/b1.epub",
	importerVersion: 1,
	isCopy: false,
});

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
	vi.mocked(reimportBook).mockClear();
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
		await click(view.getButton("Upgrade book"));
		await click(view.getButton("Upgrade"));

		expect(view.text()).toContain("Matching your words to the new text");
		expect(view.getButton("Cancel").disabled).toBe(true);
		finish({ ok: true, wordsBefore: 100, wordsAfter: 112 });
		await flush();

		expect(dialog()).toBeNull();
		expect(view.text()).toContain("Book upgraded");
		expect(view.text()).toContain("12 words came back");
	});

	it("shows a refusal with its reason and offers only Close", async () => {
		upgrade.result = Promise.resolve({ ok: false, reason: "shared-text" });
		view = await render(<BookUpgradeCard book={legacy} />);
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

	it("is not shown to a shared copy", async () => {
		view = await render(<BookUpgradeCard book={{ ...legacy, isCopy: true }} />);
		expect(view.text()).toBe("");
	});
});
