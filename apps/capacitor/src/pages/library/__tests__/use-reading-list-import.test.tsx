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
	},
}));

const { toast } = await import("../../../components/toast");
const { useReadingListImport } = await import("../use-reading-list-import");

function Harness() {
	const { importReadingList } = useReadingListImport();
	return (
		<button type="button" onClick={importReadingList}>
			Import
		</button>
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

	it("says why a file was refused, and nothing for a dismissed picker", async () => {
		mutateAsync.mockRejectedValueOnce(new Error("READING_LIST_TOO_LARGE"));
		await runImport();
		expect(toast.warning).toHaveBeenCalledWith(
			"This reading list is too large to import. Nothing was saved",
		);
		view?.unmount();
		mutateAsync.mockRejectedValueOnce(new Error("CANCELLED"));
		await runImport();
		expect(toast.warning).toHaveBeenCalledTimes(1);
		expect(toast.error).not.toHaveBeenCalled();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("names an unexpected failure", async () => {
		mutateAsync.mockRejectedValueOnce(new Error("SQLITE_BUSY"));
		await runImport();
		expect(toast.error).toHaveBeenCalledWith("Couldn't import the reading list");
	});
});
