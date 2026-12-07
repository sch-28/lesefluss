import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const navigate = vi.fn();
const deleteSeries = vi.fn();
let pathname = "/tabs/library";

vi.mock("@tanstack/react-router", () => ({
	useNavigate: () => navigate,
	useLocation: () => ({ pathname, search: {} }),
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: { useDeleteSeries: () => ({ mutate: deleteSeries }) },
}));
const books = new Map<string, { id: string; seriesId: string | null }>();
vi.mock("../../../services/db/queries/books", () => ({
	getBook: async (id: string) => books.get(id),
}));
vi.mock(
	"@lesefluss/ui/drawer",
	async () => (await import("../../../test/overlay-mocks")).drawerModule,
);
vi.mock("../../../components/confirm-dialog", () => ({
	ConfirmDialog: (p: {
		open: boolean;
		description?: string;
		onConfirm?: () => void;
		onOpenChange: (open: boolean) => void;
		onCloseAutoFocus?: (event: Event) => void;
	}) =>
		p.open ? (
			<div>
				{p.description}
				<button type="button" onClick={p.onConfirm}>
					Confirm delete
				</button>
				<button
					type="button"
					onClick={() => {
						p.onOpenChange(false);
						p.onCloseAutoFocus?.(new Event("focusoutside", { cancelable: true }));
					}}
				>
					Cancel delete
				</button>
			</div>
		) : null,
}));

const { SerialActions } = await import("../serial-actions");

const worm = { id: "wn", title: "Worm" };

let view: Rendered | undefined;
beforeEach(() => {
	vi.clearAllMocks();
	pathname = "/tabs/library";
	books.clear();
});
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("SerialActions", () => {
	it("opens the serial's details page", async () => {
		view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
		await click(view.getButton("Details"));
		expect(navigate).toHaveBeenCalledWith({
			to: "/tabs/library/series/$id",
			params: { id: "wn" },
		});
	});

	it("deletes only after the confirm, with the serial's chapters named", async () => {
		view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
		await click(view.getButton("Delete series"));
		expect(deleteSeries).not.toHaveBeenCalled();
		expect(view.text()).toContain('"Worm" and all its chapters will be removed from your library.');

		await click(view.getButton("Confirm delete"));
		expect(deleteSeries).toHaveBeenCalledWith(worm, expect.anything());
	});

	it("leaves the serial's own page once it is deleted, and stays anywhere else", async () => {
		pathname = "/tabs/library/series/wn";
		view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
		await click(view.getButton("Delete series"));
		await click(view.getButton("Confirm delete"));
		deleteSeries.mock.calls[0]?.[1].onSuccess();
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library", search: {}, replace: true });
		view.unmount();

		navigate.mockClear();
		deleteSeries.mockClear();
		pathname = "/tabs/library/series/wn2";
		view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
		await click(view.getButton("Delete series"));
		await click(view.getButton("Confirm delete"));
		deleteSeries.mock.calls[0]?.[1].onSuccess();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("leaves the reader when the open chapter is the deleted serial's (LESE-390)", async () => {
		books.set("ch1", { id: "ch1", seriesId: "wn" });
		books.set("other", { id: "other", seriesId: null });
		pathname = "/tabs/reader/ch1";
		view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
		await click(view.getButton("Delete series"));
		await click(view.getButton("Confirm delete"));
		await vi.waitFor(() => expect(deleteSeries).toHaveBeenCalled());
		deleteSeries.mock.calls[0]?.[1].onSuccess();
		expect(navigate).toHaveBeenCalledWith({ to: "/tabs/library", search: {}, replace: true });
		view.unmount();

		navigate.mockClear();
		deleteSeries.mockClear();
		pathname = "/tabs/reader/other";
		view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
		await click(view.getButton("Delete series"));
		await click(view.getButton("Confirm delete"));
		await vi.waitFor(() => expect(deleteSeries).toHaveBeenCalled());
		deleteSeries.mock.calls[0]?.[1].onSuccess();
		expect(navigate).not.toHaveBeenCalled();
	});

	it("gives focus back to the row's menu button after the dialog (LESE-390)", async () => {
		const rowButton = document.createElement("button");
		document.body.append(rowButton);
		rowButton.focus();
		try {
			view = await render(<SerialActions serial={worm} onClose={vi.fn()} />);
			await click(view.getButton("Delete series"));
			(document.activeElement as HTMLElement | null)?.blur();
			await click(view.getButton("Cancel delete"));
			expect(document.activeElement).toBe(rowButton);
		} finally {
			rowButton.remove();
		}
	});
});
