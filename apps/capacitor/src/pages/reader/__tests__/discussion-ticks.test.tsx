import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";
import { DiscussionTicks } from "../buddy-read-markers";

afterEach(() => vi.restoreAllMocks());

describe("discussion ticks", () => {
	it("a tap opens the tick nearest to it, though a close tick's hit area lies over it", async () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
			this: HTMLElement,
		) {
			return new DOMRect(Number.parseFloat(this.style.left) * 4, 0, 6, 6);
		});
		const tapped: string[] = [];
		const tick = (key: string, percent: number) => ({
			key,
			percent,
			count: 1,
			onTap: () => tapped.push(key),
		});
		const view = await render(<DiscussionTicks ticks={[tick("a", 1), tick("b", 3)]} />);
		const [, later] = view.container.querySelectorAll<HTMLButtonElement>(".reader-discussion-tick");
		const tap = (clientX: number, detail = 1) =>
			act(() => {
				later.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX, detail }));
			});
		await tap(7);
		await tap(15);
		await tap(0, 0);
		expect(tapped, "a keyboard press opens its own tick").toEqual(["a", "b", "b"]);
		view.unmount();
	});
});
