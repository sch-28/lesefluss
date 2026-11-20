import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const forceUpdate = vi.fn(async () => {});
vi.mock("../../../services/app-update", () => ({ forceUpdate }));
vi.mock("../../../utils/platform", () => ({ IS_WEB: true }));

const { UpdateAppButton } = await import("../app-update-notice");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("UpdateAppButton on the web", () => {
	it("activates the waiting build instead of reloading into the cached one", async () => {
		const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
		view = await render(<UpdateAppButton />);
		await act(async () => view?.getButton(/Reload to update/).click());
		expect(forceUpdate).toHaveBeenCalledOnce();
		expect(reload).not.toHaveBeenCalled();
	});
});
