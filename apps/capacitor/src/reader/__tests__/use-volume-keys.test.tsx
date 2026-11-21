import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../test/render";
import type { NavigationSink } from "../layouts/layout";

const native = vi.hoisted(() => ({
	enabled: [] as boolean[],
	handler: null as ((key: "up" | "down") => void) | null,
	remove: vi.fn(),
	overlay: false,
}));

vi.mock("@/services/volume-keys", () => ({
	setVolumeKeysEnabled: (enabled: boolean) => native.enabled.push(enabled),
	subscribeVolumeKeys: (handler: (key: "up" | "down") => void) => {
		native.handler = handler;
		return Promise.resolve({ remove: native.remove });
	},
}));
vi.mock("@/commands/guard", () => ({ hasOpenOverlay: () => native.overlay }));

const { useVolumeKeys } = await import("../shell/use-volume-keys");
const { scrollScreen } = await import("../shell/view-moves");

type Setup = { enabled?: boolean; invert?: boolean; rsvp?: boolean; voice?: "off" | "playing" };

function Probe({ setup, step, stepWpm }: { setup: Setup; step: () => void; stepWpm: () => void }) {
	const rsvp = setup.rsvp ? { handle: { current: { stepWpm } } } : null;
	useVolumeKeys({ enabled: setup.enabled ?? true, invert: setup.invert ?? false }, { step }, {
		rsvp,
		voice: { status: setup.voice ?? "off" },
	} as never);
	return null;
}

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	native.enabled = [];
	native.handler = null;
	native.overlay = false;
	vi.clearAllMocks();
});

async function mount(setup: Setup) {
	const step = vi.fn();
	const stepWpm = vi.fn();
	view = await render(<Probe setup={setup} step={step} stepWpm={stepWpm} />);
	return { step, stepWpm, press: (key: "up" | "down") => native.handler?.(key) };
}

describe("the volume keys on the new reader", () => {
	it("takes the keys from the volume while enabled and gives them back on leaving", async () => {
		await mount({});
		expect(native.enabled).toEqual([true]);
		view?.unmount();
		view = undefined;
		expect(native.enabled).toEqual([true, false]);
		await Promise.resolve();
		expect(native.remove).toHaveBeenCalled();
	});

	it("moves on with down and back with up, and the other way round when inverted", async () => {
		const plain = await mount({});
		plain.press("down");
		plain.press("up");
		expect(plain.step.mock.calls).toEqual([[1], [-1]]);
		view?.unmount();
		const inverted = await mount({ invert: true });
		inverted.press("down");
		expect(inverted.step.mock.calls).toEqual([[-1]]);
	});

	it("changes the speed in RSVP, as the classic reader does", async () => {
		const { step, stepWpm, press } = await mount({ rsvp: true });
		press("up");
		press("down");
		expect(stepWpm.mock.calls).toEqual([[1], [-1]]);
		expect(step).not.toHaveBeenCalled();
	});

	it("leaves the keys to the volume while reading aloud or when turned off", async () => {
		const aloud = await mount({ voice: "playing" });
		expect(native.enabled).toEqual([]);
		aloud.press("down");
		expect(aloud.step).not.toHaveBeenCalled();
		view?.unmount();
		const off = await mount({ enabled: false });
		off.press("down");
		expect(off.step).not.toHaveBeenCalled();
	});

	it("ignores a press that lands while a sheet is open or text is selected", async () => {
		const { step, press } = await mount({});
		native.overlay = true;
		press("down");
		native.overlay = false;
		const text = document.body.appendChild(document.createElement("p"));
		text.textContent = "selected words";
		const range = document.createRange();
		range.selectNodeContents(text);
		document.getSelection()?.addRange(range);
		press("down");
		document.getSelection()?.removeAllRanges();
		text.remove();
		expect(step).not.toHaveBeenCalled();
	});
});

describe("a screen in scroll mode", () => {
	it("tells the controller of a key, then scrolls most of a screen, keeping some lines in view", () => {
		const calls: string[] = [];
		const sink = { key: () => calls.push("key") } as unknown as NavigationSink;
		const viewport = document.createElement("div");
		Object.defineProperty(viewport, "clientHeight", { value: 800 });
		viewport.scrollBy = ((options: ScrollToOptions) =>
			calls.push(`scroll ${options.top}`)) as never;
		scrollScreen(viewport, sink, 1);
		scrollScreen(viewport, sink, -1);
		expect(calls).toEqual(["key", "scroll 760", "key", "scroll -760"]);
	});
});
