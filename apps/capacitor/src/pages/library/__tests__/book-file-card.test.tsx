import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { type Rendered, render } from "../../../test/render";

let stats: unknown;
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: { useStatsBook: () => ({ data: stats }) },
}));
vi.mock("../../../services/db/hooks/use-connectors", () => ({
	connectorHooks: {
		useConnections: () => ({
			data: [
				{ id: "here", label: "Comics bucket", connectedHere: true },
				{ id: "elsewhere", label: "Home server", connectedHere: false },
			],
		}),
	},
}));

const { BookFileCard } = await import("../book-file-card");

const DAY = 86_400_000;
const added = Date.UTC(2026, 2, 1);
const book = makeBook({ addedAt: added, finishedAt: added + 20 * DAY, wordCount: 312_000 });

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const labels = () =>
	[...(view?.container.querySelectorAll("dt") ?? [])].map((dt) => dt.textContent);

describe("BookFileCard", () => {
	it("leaves the dates to the journey once the book has one", async () => {
		stats = { firstReadAt: added + DAY, lastReadAt: added + 19 * DAY };
		view = await render(<BookFileCard book={book} />);
		expect(labels()).not.toContain("Added");
		expect(labels()).not.toContain("Finished");
		expect(view.text()).toContain("312,000 words");
	});

	it("shows the dates itself while the book has no journey", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		view = await render(<BookFileCard book={{ ...book, finishedAt: null }} />);
		expect(labels()).toContain("Added");
		expect(labels()).not.toContain("Finished");
	});

	it("gives a page book's length in pages, never its positions as words", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		view = await render(
			<BookFileCard book={{ ...book, positionUnit: "page", wordCount: 12_000 }} />,
		);
		expect(view.text()).toContain("12 pages");
		expect(view.text()).not.toContain("words");
	});

	it("says a comic converted at import came from a CBR", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		const comic = { ...book, fileFormat: "cbz", originalFormat: "cbz" } as const;
		view = await render(
			<BookFileCard
				book={{ ...comic, originalSha256: "b".repeat(64), sourceSha256: "a".repeat(64) }}
			/>,
		);
		expect(view.text()).toContain("CBZ (from CBR)");
		view.unmount();
		view = await render(
			<BookFileCard
				book={{ ...comic, originalSha256: "a".repeat(64), sourceSha256: "a".repeat(64) }}
			/>,
		);
		expect(view.text()).not.toContain("from CBR");
	});

	it("names a synced page book's original format, not its empty text row's (LESE-372)", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		view = await render(
			<BookFileCard
				book={{ ...book, positionUnit: "page", fileFormat: "txt", originalFormat: "cbz" }}
			/>,
		);
		expect(view.text()).toContain("CBZ");
		expect(view.text()).not.toContain("TXT");
	});

	it("names the storage connection a book came from (LESE-335)", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		const source = (sourceConnectorId: string | null) =>
			render(<BookFileCard book={{ ...book, sourceConnectorId, sourcePath: "a/one.cbz" }} />);
		view = await source("here");
		expect(view.text()).toContain("Comics bucket");
		expect(view.text()).not.toContain("Imported file");
		view.unmount();
		view = await source("elsewhere");
		expect(view.text()).toContain("Home server, not set up on this device");
		view.unmount();
		view = await source("gone");
		expect(view.text()).toContain("Your storage, not set up on this device");
		view.unmount();
		view = await source(null);
		expect(view.text()).toContain("Imported file");
	});
});
