import { afterEach, describe, expect, it, vi } from "vitest";
import { makeBook } from "@/test/book-fixture";
import { flush, type Rendered, render } from "@/test/render";

vi.mock("@/services/db/hooks/use-connectors", () => ({
	connectorHooks: {
		useConnections: () => ({
			data: [
				{
					id: "row-9",
					label: "Owen's comics",
					connectedHere: true,
					sharedBy: "owen",
					sharedByConnectorId: "owen-c1",
				},
			],
		}),
	},
}));
vi.mock("@/services/originals", async (importOriginal) => ({
	...(await importOriginal<object>()),
	canKeepOriginals: () => true,
}));

const { KeepOfflineRow } = await import("../keep-offline-row");
const { keepBookOffline } = await import("@/services/connectors/streamed-book");

const copy = makeBook({
	id: "atlas-copy",
	positionUnit: "page",
	isCopy: true,
	copyConnectorId: "owen-c1",
	copyPath: "comics/atlas.cbz",
	copyOwnerId: "owen",
	copyConnectorLabel: "Owen's comics",
});

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("Keep offline on a copy streaming from its owner's storage (LESE-368.8)", () => {
	it("is not offered, though the copy's place is reachable here", async () => {
		view = await render(<KeepOfflineRow book={copy} />);
		await flush();
		expect(view.container.innerHTML).toBe("");
	});

	it("refuses to keep it offline", async () => {
		await expect(keepBookOffline(copy)).rejects.toThrow("SOURCE_NOT_FOUND");
	});
});
