import { afterEach, describe, expect, it, vi } from "vitest";
import { allCommands } from "@/commands/registry";
import { type Rendered, render } from "../../../test/render";
import { PausableView } from "../pausable-view";

type Finger = { identifier: number; clientX: number; clientY: number };

let rendered: Rendered | undefined;
afterEach(() => {
	rendered?.unmount();
	rendered = undefined;
});

const touch = (type: string, touches: Finger[], changedTouches: Finger[], timeStamp: number) =>
	Object.defineProperties(new Event(type), {
		touches: { value: touches },
		changedTouches: { value: changedTouches },
		timeStamp: { value: timeStamp },
	});

async function area(isFree = true) {
	const onTap = vi.fn();
	rendered = await render(
		<PausableView pause={{ paused: false, toggle: onTap, overlay: null }} isFree={isFree}>
			<div data-testid="page" />
		</PausableView>,
	);
	const page = rendered.container.querySelector("[data-testid=page]") as HTMLElement;
	return { onTap, page };
}

const a = { identifier: 0, clientX: 100, clientY: 200 };
const b = { identifier: 1, clientX: 200, clientY: 200 };

describe("PausableView on a page (LESE-409)", () => {
	it("a two-finger tap on the page pauses", async () => {
		const { onTap, page } = await area();
		page.dispatchEvent(touch("touchstart", [a, b], [a, b], 0));
		page.dispatchEvent(touch("touchend", [], [a, b], 120));
		expect(onTap).toHaveBeenCalledTimes(1);
	});

	it("a pinch to zoom does not pause", async () => {
		const { onTap, page } = await area();
		page.dispatchEvent(touch("touchstart", [a, b], [a, b], 0));
		const apart = [
			{ ...a, clientX: 40 },
			{ ...b, clientX: 260 },
		];
		page.dispatchEvent(touch("touchmove", apart, apart, 60));
		page.dispatchEvent(touch("touchend", [], apart, 120));
		expect(onTap).not.toHaveBeenCalled();
	});

	it("a two-finger tap while drawing does not pause (LESE-439.1 ac-3)", async () => {
		const { onTap, page } = await area(false);
		page.dispatchEvent(touch("touchstart", [a, b], [a, b], 0));
		page.dispatchEvent(touch("touchend", [], [a, b], 120));
		expect(onTap).not.toHaveBeenCalled();
	});

	it("one finger does not pause", async () => {
		const { onTap, page } = await area();
		page.dispatchEvent(touch("touchstart", [a], [a], 0));
		page.dispatchEvent(touch("touchend", [], [a], 80));
		expect(onTap).not.toHaveBeenCalled();
	});

	it("offers Pause reading on P, and not while a sheet holds the keys", async () => {
		const { onTap } = await area();
		const pause = () => allCommands().find((command) => command.id === "reader.pause");
		expect(pause()).toMatchObject({ title: "Pause reading", keys: ["p"], scope: "reader" });
		expect(pause()?.when?.()).toBe(true);
		pause()?.run();
		expect(onTap).toHaveBeenCalledTimes(1);
		rendered?.unmount();
		rendered = undefined;
		await area(false);
		expect(pause()?.when?.()).toBe(false);
	});
});
