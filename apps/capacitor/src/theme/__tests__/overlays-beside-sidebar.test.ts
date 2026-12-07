import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../toast.css"), "utf8");
const ruleFor = (selector: string) =>
	css.match(new RegExp(`${selector.replace(/[[\]()"]/g, "\\$&")}[^{]*\\{([^}]*)\\}`))?.[1];

describe("overlays beside the desktop sidebar (LESE-372)", () => {
	it("centres a dialog over the content column and keeps it inside a narrow one", () => {
		const rule = ruleFor('[data-slot="alert-dialog-content"])');
		expect(rule).toContain("left: calc(50% + var(--side-nav-w) / 2)");
		expect(rule).toContain("width: calc(100% - var(--side-nav-w) - 2rem)");
		expect(css, "from the sidebar's own breakpoint, not only on wide windows").not.toContain(
			"min-width: 1100px",
		);
	});

	it("keeps a bottom sheet within the content column", () => {
		const rule = ruleFor('[data-slot="drawer-content"][data-vaul-drawer-direction="bottom"]');
		expect(rule).toContain("left: calc(var(--side-nav-w) + 1rem)");
		expect(rule).toContain("width: auto");
	});
});
