import { afterEach, describe, expect, it, vi } from "vitest";
import { click, render } from "@/test/render";

const settings = vi.hoisted(() => ({ useOwnStorage: false as boolean | undefined, save: vi.fn() }));
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({
			data:
				settings.useOwnStorage === undefined
					? undefined
					: { useOwnStorage: settings.useOwnStorage },
		}),
		useSaveSettings: () => ({ mutate: settings.save, isPending: false }),
	},
}));

const { StorageOffNote } = await import("../storage-off-note");

afterEach(() => {
	document.body.innerHTML = "";
	settings.save.mockReset();
});

describe("StorageOffNote (LESE-377)", () => {
	it("says a received connection is hidden while the switch is off, and turns it on", async () => {
		settings.useOwnStorage = false;
		const view = await render(<StorageOffNote />);
		expect(view.text()).toContain("Your storage is off on this device");
		await click(view.getButton("Turn it on"));
		expect(settings.save).toHaveBeenCalledWith({ useOwnStorage: true });
	});

	it("says nothing while the switch is on or the settings load", async () => {
		for (const state of [true, undefined]) {
			settings.useOwnStorage = state;
			const view = await render(<StorageOffNote />);
			expect(view.text()).toBe("");
			view.unmount();
		}
	});
});
