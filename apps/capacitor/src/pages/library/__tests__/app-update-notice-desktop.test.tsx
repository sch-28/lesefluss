import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

vi.mock("../../../services/app-update", () => ({ forceUpdate: vi.fn(async () => {}) }));
vi.mock("../../../utils/platform", () => ({ IS_WEB: true, IS_DESKTOP: true }));

const { AppUpdateNotice, UpdateAppButton } = await import("../app-update-notice");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("the update notice in the desktop app", () => {
	it("says which books need a newer version but offers no reload", async () => {
		view = await render(<AppUpdateNotice count={2} onDismiss={() => {}} />);
		expect(view.text()).toContain("2 books in your account need a newer version");
		expect(view.queryButton(/Reload to update/)).toBeNull();
		expect(view.queryButton("Dismiss")).not.toBeNull();
	});

	it("leaves the withheld-only empty library without an update button", async () => {
		view = await render(<UpdateAppButton />);
		expect(view.container.querySelector("button")).toBeNull();
	});
});
