import { useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "../../../test/render";

const setHidden = vi.hoisted(() => vi.fn((_options: { hidden: boolean }) => Promise.resolve()));
const platform = vi.hoisted(() => ({ name: "android" }));
vi.mock("@capacitor/core", () => ({
	Capacitor: { getPlatform: () => platform.name },
	registerPlugin: () => ({ setHidden }),
}));

const { useHiddenSystemSelectionMenu } = await import("../index");

function Reader({ id = "book" }: { id?: string }) {
	const hostRef = useRef<HTMLDivElement>(null);
	useHiddenSystemSelectionMenu(hostRef);
	return (
		<div>
			<div ref={hostRef} data-testid={id}>
				<p>Book text</p>
			</div>
			<div data-selection-bar>
				<button type="button">Highlight</button>
			</div>
			<div data-testid={`${id}-sheet`}>Dictionary entry</div>
		</div>
	);
}

const press = (el: Element) =>
	el.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
const calls = () =>
	setHidden.mock.calls.map(([options]) => (options as { hidden: boolean }).hidden);

describe("useHiddenSystemSelectionMenu", () => {
	beforeEach(() => {
		setHidden.mockClear();
		platform.name = "android";
	});

	it("hides the menu while mounted and shows it again after", async () => {
		const view = await render(<Reader />);
		expect(calls()).toEqual([true]);
		view.unmount();
		expect(calls()).toEqual([true, false]);
	});

	it("keeps it hidden when a second reader mounts before the first unmounts", async () => {
		const first = await render(<Reader id="first" />);
		const second = await render(<Reader id="second" />);
		first.unmount();
		expect(calls()).toEqual([true]);
		second.unmount();
		expect(calls()).toEqual([true, false]);
	});

	it("gives the menu back to a touch outside the book, and hides it on the book again", async () => {
		const view = await render(<Reader />);
		press(view.container.querySelector('[data-testid="book-sheet"]') as Element);
		expect(calls()).toEqual([true, false]);
		press(view.container.querySelector("p") as Element);
		expect(calls()).toEqual([true, false, true]);
		view.unmount();
	});

	it("decides nothing on a touch of the app's selection bar", async () => {
		const view = await render(<Reader />);
		press(view.getButton("Highlight"));
		expect(calls()).toEqual([true]);
		view.unmount();
	});

	it("does nothing off Android", async () => {
		platform.name = "web";
		(await render(<Reader />)).unmount();
		expect(setHidden).not.toHaveBeenCalled();
	});
});
