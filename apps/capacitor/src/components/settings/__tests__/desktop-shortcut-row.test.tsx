import { afterEach, describe, expect, it } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { DesktopShortcutRow } from "../desktop-shortcut-row";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

describe("the desktop shortcut's bind line (LESE-372)", () => {
	it("wraps a long AppImage path only after its slashes, keeping the text whole", async () => {
		const bindLine = "bind = CTRL ALT, L, exec, /home/user/Apps/lesefluss-3.1.0.AppImage --toggle";
		view = await render(
			<DesktopShortcutRow
				accelerator={undefined}
				status={{ accelerator: "", state: "off", bindLine, bindTarget: "hyprland" }}
				onChange={async () => {}}
			/>,
		);
		const code = view.container.querySelector("code");
		expect(code?.textContent).toBe(bindLine);
		expect(code?.querySelectorAll("wbr")).toHaveLength(bindLine.split("/").length - 1);
		expect(code?.innerHTML).toContain("/<wbr>Apps/<wbr>lesefluss-3.1.0.AppImage");
	});
});
