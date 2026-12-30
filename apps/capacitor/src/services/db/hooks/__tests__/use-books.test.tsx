import { describe, expect, it, vi } from "vitest";
import { flush, render } from "../../../../test/render";

const getBooks = vi.hoisted(() => vi.fn(async () => [{ id: "b1" }, { id: "b2" }, { id: "b3" }]));
vi.mock("../../queries", () => ({ queries: { getBooks, getBookCovers: async () => new Map() } }));

const { bookHooks } = await import("../use-books");
const { hideWhileDeleting } = await import("../books-being-deleted");

describe("useBooks", () => {
	it("leaves out books a running delete will remove, until it ends (LESE-426)", async () => {
		const show = hideWhileDeleting(["b1", "b2"]);
		let ids: string[] | undefined;
		function Probe() {
			ids = bookHooks.useBooks().data?.books.map((b) => b.id);
			return null;
		}
		const view = await render(<Probe />);
		await flush();
		expect(ids).toEqual(["b3"]);
		show();
		await view.queryClient.invalidateQueries({ queryKey: ["books"] });
		await flush();
		expect(ids).toEqual(["b1", "b2", "b3"]);
		view.unmount();
	});
});
