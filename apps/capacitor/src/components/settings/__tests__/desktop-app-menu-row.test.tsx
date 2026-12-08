import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { DesktopAppMenuRow } from "../desktop-app-menu-row";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const toggle = () => view?.container.querySelector<HTMLButtonElement>('[role="switch"]') ?? null;

describe("Settings › Desktop, Show in the app menu (LESE-398)", () => {
	it("is absent outside an AppImage and while the shell has not answered", async () => {
		view = await render(
			<DesktopAppMenuRow exists={null} pending={undefined} onChange={() => {}} />,
		);
		expect(view.text()).toBe("");
		await view.rerender(
			<DesktopAppMenuRow exists={undefined} pending={undefined} onChange={() => {}} />,
		);
		expect(view.text()).toBe("");
	});

	it("shows whether the entry exists and turns it on", async () => {
		const onChange = vi.fn();
		view = await render(
			<DesktopAppMenuRow exists={false} pending={undefined} onChange={onChange} />,
		);
		expect(view.text()).toContain("Show in the app menu");
		expect(view.text()).toContain("outside Downloads");
		expect(toggle()?.getAttribute("aria-checked")).toBe("false");
		await act(async () => toggle()?.click());
		expect(onChange).toHaveBeenCalledWith(true);
	});

	it("holds the new value and waits while the entry is written", async () => {
		view = await render(<DesktopAppMenuRow exists={true} pending={false} onChange={() => {}} />);
		expect(toggle()?.getAttribute("aria-checked")).toBe("false");
		expect(toggle()?.disabled).toBe(true);
	});
});
