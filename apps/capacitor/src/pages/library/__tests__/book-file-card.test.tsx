import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../test/book-fixture";
import { flush, type Rendered, render } from "../../../test/render";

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

vi.mock("../../../services/social/friends", () => ({
	useRelationships: () => ({
		data: { friends: [{ userId: "ada", name: "Ada", handle: "ada" }] },
		isPending: false,
	}),
}));

let fileSize: number | null = null;
vi.mock("../../../services/originals", () => ({
	originalFileSize: async () => fileSize,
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

	it("names a storage copy's format from its path, and its owner's storage as the source (LESE-377)", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		const copy = makeBook({
			...book,
			positionUnit: "page",
			fileFormat: "txt",
			originalFormat: null,
			isCopy: true,
			copyOwnerId: "ada",
			copyConnectorId: "a1b2c3d4",
			copyPath: "library/c368-comic-A.CBZ",
			copyConnectorLabel: "Ada MinIO",
		});
		view = await render(<BookFileCard book={copy} />);
		expect(view.text()).toContain("CBZ");
		expect(view.text()).not.toContain("TXT");
		expect(view.text()).toContain("Ada MinIO, shared by Ada");
		expect(view.text()).not.toContain("Imported file");
		view.unmount();
		view = await render(<BookFileCard book={{ ...copy, copyPath: "library/notes.pdf" }} />);
		expect(view.text()).toContain("PDF");
		view.unmount();
		view = await render(
			<BookFileCard
				book={{
					...copy,
					copyPath: null,
					copyConnectorId: null,
					copyConnectorLabel: null,
					copyPlaceWithheld: true,
				}}
			/>,
		);
		expect(view.text()).toContain("Ada's storage, shared by Ada");
	});

	it("gives a book's kept file size, never its text's (LESE-414.4 ac-2)", async () => {
		stats = { firstReadAt: null, lastReadAt: null };
		const pdf = {
			...book,
			fileFormat: "pdf",
			size: 164.6 * 1024,
			filePath: "originals/x.pdf",
		} as const;
		fileSize = 655 * 1024;
		view = await render(<BookFileCard book={pdf} />);
		await flush();
		expect(view.text()).toContain("655");
		expect(view.text()).not.toContain("164.6");
		view.unmount();
		fileSize = null;
		for (const filePath of ["originals/gone.pdf", null]) {
			view = await render(<BookFileCard book={{ ...pdf, filePath }} />);
			await flush();
			expect(view.text()).not.toContain("Size");
			view.unmount();
		}
		view = await render(<BookFileCard book={{ ...pdf, fileFormat: "txt", filePath: null }} />);
		expect(view.text()).toContain("164.6 KB");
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
