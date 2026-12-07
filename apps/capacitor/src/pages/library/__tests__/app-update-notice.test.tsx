import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const forceUpdate = vi.fn(async () => {});
vi.mock("../../../services/app-update", () => ({ forceUpdate }));
vi.mock("../../../utils/platform", () => ({ IS_WEB: true, IS_DESKTOP: false }));

const { AppUpdateNotice, UpdateAppButton, withheldOnlyCopy } = await import("../app-update-notice");
const { EmptyState } = await import("../../../components/empty-state");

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

	it("shows the reload as pending while the new build installs, and again once it gave up", async () => {
		let settle = () => {};
		forceUpdate.mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)));
		view = await render(<AppUpdateNotice count={1} onDismiss={() => {}} />);
		await act(async () => view?.getButton(/Reload to update/).click());
		const pending = view.getButton(/Reloading…/);
		expect(pending.disabled).toBe(true);
		await act(async () => settle());
		expect(view.getButton(/Reload to update/).disabled).toBe(false);
	});

	it("keeps its width while reloading: the longer label stays laid out, only hidden", async () => {
		let settle = () => {};
		forceUpdate.mockImplementationOnce(() => new Promise<void>((resolve) => (settle = resolve)));
		view = await render(<UpdateAppButton />);
		const visibleLabels = () =>
			[...(view?.getButton(/Reload/).querySelectorAll("span span") ?? [])].map((s) =>
				s.classList.contains("invisible") ? null : s.textContent,
			);
		expect(visibleLabels()).toEqual(["Reload to update", null]);
		await act(async () => view?.getButton(/Reload to update/).click());
		expect(view.getButton("Reloading…").textContent).toContain("Reload to update");
		expect(visibleLabels()).toEqual([null, "Reloading…"]);
		await act(async () => settle());
	});
});

describe("AppUpdateNotice", () => {
	it("is announced as a status, counts the books, and dismisses", async () => {
		const onDismiss = vi.fn();
		view = await render(<AppUpdateNotice count={2} onDismiss={onDismiss} />);
		const bar = view.container.querySelector('[role="status"]');
		expect(bar?.textContent).toContain("2 books in your account need a newer version");
		expect(view.queryButton(/Reload to update/)).not.toBeNull();
		await act(async () => view?.getButton("Dismiss").click());
		expect(onDismiss).toHaveBeenCalledOnce();
	});
});

describe("the withheld-only empty library", () => {
	it("names the one book, says nothing is lost, and offers the update", async () => {
		const copy = withheldOnlyCopy(1);
		view = await render(
			<EmptyState title={copy.title} page action={<UpdateAppButton />}>
				{copy.body}
			</EmptyState>,
		);
		expect(view.text()).toContain("Update Lesefluss to open your book");
		expect(view.text()).toContain("One book in your account needs a newer version");
		expect(view.text()).toContain("Nothing is lost: update and it shows up.");
		expect(view.queryButton(/Reload to update/)).not.toBeNull();
	});

	it("counts several books", () => {
		expect(withheldOnlyCopy(3)).toEqual({
			title: "Update Lesefluss to open your books",
			body: "3 books in your account need a newer version of Lesefluss to open here. Nothing is lost: update and they show up.",
		});
	});
});
