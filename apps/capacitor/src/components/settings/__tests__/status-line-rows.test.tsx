import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";

const settings = vi.hoisted(() => ({
	current: { readerStatusLine: false, readerStatusItems: "page,percent,chapterLeft,clock" },
}));
const save = vi.hoisted(() => vi.fn());
vi.mock("@/services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: settings.current }),
		useSaveSettings: () => ({ mutate: save }),
	},
}));

const { StatusLineRows } = await import("../status-line-rows");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	save.mockClear();
	settings.current = {
		readerStatusLine: false,
		readerStatusItems: "page,percent,chapterLeft,clock",
	};
});

const chip = (name: string) => view?.getButton(name) as HTMLButtonElement;

describe("Settings > Reader, status line", () => {
	it("is off by default and shows no items until it is on", async () => {
		view = await render(<StatusLineRows />);
		expect(view.text()).toContain("Status line");
		expect(view.queryButton("Battery")).toBeNull();
		await click(view.container.querySelector<HTMLElement>("#reader-status-line") as HTMLElement);
		expect(save).toHaveBeenCalledWith({ readerStatusLine: true });
	});

	it("turns items on and off, and the last one cannot go", async () => {
		settings.current = { readerStatusLine: true, readerStatusItems: "page,clock" };
		view = await render(<StatusLineRows />);
		expect(chip("Page").getAttribute("aria-pressed")).toBe("true");
		await click(chip("Battery"));
		expect(save).toHaveBeenLastCalledWith({ readerStatusItems: "page,clock,battery" });
		await click(chip("Page"));
		expect(save).toHaveBeenLastCalledWith({ readerStatusItems: "clock" });

		view.unmount();
		settings.current = { readerStatusLine: true, readerStatusItems: "clock" };
		view = await render(<StatusLineRows />);
		expect(chip("Clock").disabled).toBe(true);
	});
});
