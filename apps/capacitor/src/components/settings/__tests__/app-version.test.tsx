import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const desktop = vi.hoisted(() => ({ bridge: null as { version?: string } | null }));
vi.mock("@/services/desktop", () => ({ getDesktopBridge: () => desktop.bridge }));

const { AppVersionLine, appVersionLabel } = await import("../app-version");

let view: Rendered | undefined;

afterEach(() => {
	view?.unmount();
	view = undefined;
	localStorage.clear();
	desktop.bridge = null;
});

describe("the app version line", () => {
	it("is a plain line: quick taps no longer unlock Labs or store anything", async () => {
		view = await render(<AppVersionLine />);
		const line = view.container.querySelector<HTMLElement>("[data-testid=app-version]");
		expect(line?.tagName).toBe("P");
		for (let i = 0; i < 10; i++) if (line) await click(line);
		expect(localStorage.length).toBe(0);
	});

	it("names the desktop app's own version in the desktop app, not the web app's date", () => {
		desktop.bridge = { version: "3.1.0" };
		expect(appVersionLabel(null)).toBe("Desktop app, version 3.1.0");
		desktop.bridge = null;
		expect(appVersionLabel(null)).toMatch(/^Web app, updated /);
	});
});
