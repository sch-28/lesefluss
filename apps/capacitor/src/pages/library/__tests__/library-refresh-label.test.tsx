import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const sync = vi.hoisted(() => ({ isLoggedIn: false }));
const ble = vi.hoisted(() => ({ isConnected: false }));

vi.mock("../../../contexts/sync-context", () => ({ useSyncContext: () => sync }));
vi.mock("../../../contexts/ble-context", () => ({ useBLE: () => ble }));

const { useLibraryRefreshLabel, watchCheckWhen } = await import("../library-refresh-label");

function When() {
	return <p>{watchCheckWhen(useLibraryRefreshLabel())}</p>;
}

describe("useLibraryRefreshLabel (LESE-335)", () => {
	let view: Rendered | undefined;
	afterEach(() => view?.unmount());

	it("names no Sync for a signed-out reader, only the checks that exist for them", async () => {
		sync.isLoggedIn = false;
		ble.isConnected = false;
		view = await render(<When />);
		expect(view.text()).toContain("when the app opens or you tap Check folders in the library");
		expect(view.text()).not.toMatch(/\bSync\b/);
	});

	it("names Sync for a signed-in reader", async () => {
		sync.isLoggedIn = true;
		ble.isConnected = false;
		view = await render(<When />);
		expect(view.text()).toContain("when the app opens or you tap Sync in the library");
	});

	it("names Sync for a signed-out reader with a device connected, as the library's button does", async () => {
		sync.isLoggedIn = false;
		ble.isConnected = true;
		view = await render(<When />);
		expect(view.text()).toContain("when the app opens or you tap Sync in the library");
	});
});
