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
vi.mock(
	"@lesefluss/ui/drawer",
	async () => (await import("../../../test/overlay-mocks")).drawerModule,
);
vi.mock("../../../components/confirm-dialog", () => ({
	ConfirmDialog: (p: { open: boolean; description?: string; onConfirm?: () => void }) =>
		p.open ? (
			<div>
				{p.description}
				<button type="button" onClick={p.onConfirm}>
					Confirm delete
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
});
