import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "../../../../test/book-fixture";
import { flush, type Rendered, render } from "../../../../test/render";
import type { BookActionEntry } from "../use-book-actions";

const state = vi.hoisted(() => ({
	exportOriginal: vi.fn(),
	info: vi.fn(),
	error: vi.fn(),
	mutate: vi.fn(),
	canExportWithDrawings: vi.fn(() => false),
	exportWithDrawingsToasted: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ navigate: vi.fn() }) }));
vi.mock("../../../../contexts/sync-context", () => ({
	useSyncContext: () => ({ isLoggedIn: false }),
}));
vi.mock("../../../../services/db/hooks/use-cloud-storage", () => ({ useCloudStorage: () => ({}) }));
vi.mock("../../../../services/db/hooks", () => {
	const mutation = () => ({ mutate: state.mutate });
	return {
		queryHooks: {
			useUpdateBook: mutation,
			useResetBookProgress: mutation,
			useSetBookFinished: mutation,
			useDeleteBook: mutation,
			useSeriesMemberships: () => ({ data: new Set() }),
		},
	};
});
vi.mock("../../../../services/export/original", () => ({ exportOriginal: state.exportOriginal }));
vi.mock("../../../../services/export/drawings", () => ({
	canExportWithDrawings: state.canExportWithDrawings,
	exportWithDrawingsToasted: state.exportWithDrawingsToasted,
}));
vi.mock("../../../../components/toast", () => ({
	toast: { info: state.info, error: state.error },
}));

const { useBookActions } = await import("../use-book-actions");

const comic = makeBook({ id: "comic", fileFormat: "cbz", positionUnit: "page" });
const novel = makeBook({ id: "novel", fileFormat: "epub" });
const textPdf = makeBook({ id: "text-pdf", fileFormat: "pdf", filePath: "books/text-pdf.pdf" });

let entriesFor: (book: typeof comic) => BookActionEntry[] = () => [];
function Probe() {
	entriesFor = useBookActions({ surface: "detail" }).entriesFor;
	return null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	vi.clearAllMocks();
});

const exportEntry = (book: typeof comic) => entriesFor(book).find((e) => e.id === "export");

describe("Export file (LESE-262.8 ac-4)", () => {
	it("is offered for a page book and a text PDF, not for a book read as text only", async () => {
		view = await render(<Probe />);
		expect(exportEntry(comic)?.label).toBe("Export file");
		expect(exportEntry(textPdf)?.label, "LESE-413.8 ac-5").toBe("Export file");
		expect(exportEntry(novel)).toBeUndefined();
	});

	it("says the file is not on this device when it is missing, and writes nothing to the book", async () => {
		view = await render(<Probe />);
		state.exportOriginal.mockResolvedValue("missing");
		const entry = exportEntry(comic);
		if (entry?.kind !== "item") throw new Error("no Export file");
		entry.onSelect();
		await flush();
		expect(state.exportOriginal).toHaveBeenCalledWith(comic);
		expect(state.info).toHaveBeenCalledWith("This file isn't on this device");
		expect(state.mutate).not.toHaveBeenCalled();
	});

	it("stays quiet on an export or a dismissed share, and says so when the export fails", async () => {
		view = await render(<Probe />);
		const entry = exportEntry(comic);
		if (entry?.kind !== "item") throw new Error("no Export file");
		for (const outcome of ["exported", "dismissed"]) {
			state.exportOriginal.mockResolvedValueOnce(outcome);
			entry.onSelect();
			await flush();
		}
		expect(state.info).not.toHaveBeenCalled();
		state.exportOriginal.mockRejectedValueOnce(new Error("disk"));
		entry.onSelect();
		await flush();
		expect(state.error).toHaveBeenCalledWith("Couldn't export the file");
	});
});

describe("Export with drawings (LESE-297.5 ac-3)", () => {
	const drawingsEntry = (book: typeof comic) =>
		entriesFor(book).find((e) => e.id === "export-drawings");

	it("is offered next to Export file only when the book can export with drawings", async () => {
		view = await render(<Probe />);
		expect(drawingsEntry(comic)).toBeUndefined();
		state.canExportWithDrawings.mockReturnValue(true);
		expect(drawingsEntry(comic)?.label).toBe("Export with drawings");
		expect(drawingsEntry(textPdf)?.label, "LESE-413.8 ac-5").toBe("Export with drawings");
		expect(drawingsEntry(novel)).toBeUndefined();
		state.canExportWithDrawings.mockReturnValue(false);
	});

	it("exports the book with its drawings when picked", async () => {
		view = await render(<Probe />);
		state.canExportWithDrawings.mockReturnValue(true);
		const entry = drawingsEntry(comic);
		if (entry?.kind !== "item") throw new Error("no Export with drawings");
		entry.onSelect();
		await flush();
		expect(state.exportWithDrawingsToasted).toHaveBeenCalledWith(comic);
		state.canExportWithDrawings.mockReturnValue(false);
	});
});
