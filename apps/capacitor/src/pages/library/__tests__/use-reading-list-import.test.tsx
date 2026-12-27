import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const mutateAsync = vi.fn();
const setDisplay = vi.fn();
const navigate = vi.fn();

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));
vi.mock("../../../components/toast", () => ({
	toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useImportReadingList: () => ({ mutateAsync, reset: () => {}, isPending: false }),
		useSetCollectionDisplay: () => ({ mutate: setDisplay }),
		useCollections: () => ({ data: [{ name: "Reading order" }] }),
	},
}));

vi.mock("../reading-list-import-dialog", () => ({
	ReadingListImportDialog: (p: {
		open: boolean;
		takenNames: string[];
		onCreate: (list: unknown) => void;
	}) =>
		p.open ? (
			<button
				type="button"
				data-taken-names={p.takenNames.join("|")}
				onClick={() => p.onCreate(LIST)}
			>
				Create collection
			</button>
		) : null,
}));

const LIST = { name: "Marvel part 7", entries: [] };

const { toast } = await import("../../../components/toast");
const { useReadingListImport } = await import("../use-reading-list-import");

function Harness() {
	const { importReadingList, dialog } = useReadingListImport();
	return (
		<>
			<button type="button" onClick={() => importReadingList()}>
				Import
			</button>
			{dialog}
		</>
	);
}

let view: Rendered | undefined;
beforeEach(() => vi.clearAllMocks());
afterEach(() => {
	view?.unmount();
	view = undefined;
});

async function runImport() {
	view = await render(<Harness />);
	await click(view.getButton("Import"));
	expect(mutateAsync).not.toHaveBeenCalled();
	await click(view.getButton("Create collection"));
	expect(mutateAsync).toHaveBeenCalledWith(LIST);
}

describe("useReadingListImport", () => {
	it("opens the new collection and offers the card display", async () => {
		mutateAsync.mockResolvedValueOnce({
			collectionId: "c1",
			name: "Marvel part 7",
			total: 80,
			inLibrary: 34,
		});
		await runImport();
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/collections/$id",
			params: { id: "c1" },
		});
		const [message, options] = vi.mocked(toast.success).mock.calls[0];
		expect(message).toBe("Marvel part 7: 34 of 80 issues in your library");
		expect(options?.action?.label).toBe("Show as one card");
		expect(setDisplay).not.toHaveBeenCalled();
		options?.action?.onClick();
		expect(setDisplay).toHaveBeenCalledWith({ id: "c1", display: "card" });
	});

	it("names no issue count for a list of events only (LESE-421.2)", async () => {
		mutateAsync.mockResolvedValueOnce({
			collectionId: "c1",
			name: "Events",
			total: 0,
			inLibrary: 0,
		});
		await runImport();
		expect(vi.mocked(toast.success).mock.calls[0][0]).toBe("Events: created");
	});

	it("tells the dialog which names collections already have", async () => {
		view = await render(<Harness />);
		await click(view.getButton("Import"));
		expect(view.getButton("Create collection").dataset.takenNames).toBe("Reading order");
	});

	it("closes the dialog once the collection is made", async () => {
		mutateAsync.mockResolvedValueOnce({ collectionId: "c1", name: "x", total: 1, inLibrary: 0 });
		await runImport();
		expect(view?.queryButton("Create collection")).toBeNull();
	});

	it("says why a list was refused and keeps the dialog open", async () => {
		mutateAsync.mockRejectedValueOnce(new Error("COLLECTION_ENTRIES_FULL"));
		await runImport();
		expect(toast.warning).toHaveBeenCalledWith(
			"Your collections hold too many issues to sync another list this long. Nothing was saved",
		);
		expect(toast.error).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
		expect(view?.queryButton("Create collection")).not.toBeNull();
	});

	it("names an unexpected failure", async () => {
		mutateAsync.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
		await runImport();
		expect(toast.error).toHaveBeenCalledWith("Couldn't import the reading order");
	});
});
