import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";

const state = vi.hoisted(() => ({
	settings: { readerSystemBrightness: true, readerBrightness: 50 } as Record<string, unknown>,
	save: vi.fn(),
	setBrightness: vi.fn(),
}));
vi.mock("../../../services/db/hooks", () => ({
	queryHooks: {
		useSettings: () => ({ data: state.settings }),
		useSaveSettings: () => ({ mutate: state.save }),
	},
}));
vi.mock("../../../services/reader-window", async (importActual) => ({
	...(await importActual<typeof import("../../../services/reader-window")>()),
	setWindowBrightness: state.setBrightness,
}));

const { BrightnessControl } = await import("../brightness-control");

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	vi.clearAllMocks();
	state.settings = { readerSystemBrightness: true, readerBrightness: 50 };
});

async function mount(livePreview?: boolean) {
	view = await render(<BrightnessControl labelClassName="" livePreview={livePreview} />);
	const thumb = view.container.querySelector<HTMLElement>('[aria-label="Brightness"]');
	const toggle = view.container.querySelector<HTMLElement>('[aria-label="Use system brightness"]');
	if (!thumb || !toggle) throw new Error("no control");
	return { thumb, toggle };
}

function key(el: HTMLElement, name: string) {
	act(() => {
		el.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
	});
}

describe("BrightnessControl", () => {
	it("changes the screen at once and saves the value, leaving the system brightness", async () => {
		const { thumb } = await mount();
		key(thumb, "ArrowRight");
		expect(state.setBrightness).toHaveBeenCalledWith(0.51);
		expect(state.save).toHaveBeenCalledWith({
			readerBrightness: 51,
			readerSystemBrightness: false,
		});
		expect(thumb.getAttribute("aria-valuetext")).toBe("51%");
	});

	it("gives the screen back to the device with Use system brightness", async () => {
		state.settings = { readerSystemBrightness: false, readerBrightness: 30 };
		const { toggle } = await mount();
		expect(toggle.getAttribute("aria-checked")).toBe("false");
		act(() => toggle.click());
		expect(state.save).toHaveBeenCalledWith({ readerSystemBrightness: true });
	});

	it("outside the reader saves the value without changing the screen", async () => {
		const { thumb } = await mount(false);
		key(thumb, "ArrowRight");
		expect(state.setBrightness).not.toHaveBeenCalled();
		expect(state.save).toHaveBeenCalledWith({
			readerBrightness: 51,
			readerSystemBrightness: false,
		});
	});
});
