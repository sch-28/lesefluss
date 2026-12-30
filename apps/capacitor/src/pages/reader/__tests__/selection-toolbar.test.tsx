import { afterEach, describe, expect, it, vi } from "vitest";
import { click, type Rendered, render } from "../../../test/render";
import SelectionToolbar from "../selection-toolbar";

const toastInfo = vi.hoisted(() => vi.fn());
vi.mock("../../../components/toast", () => ({ toast: { info: toastInfo } }));

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	toastInfo.mockClear();
});

const noop = () => {};
const mount = (onLookup = noop, onCopy = noop) =>
	render(
		<SelectionToolbar
			step="actions"
			selectedColor={null}
			onHighlight={noop}
			onCopy={onCopy}
			onColorChange={noop}
			onNote={noop}
			onLookup={onLookup}
			onAddToGlossary={noop}
			onDelete={noop}
		/>,
	);

const action = (v: Rendered, label: string) =>
	[...v.container.querySelectorAll("button")].find((b) => b.textContent === label) as HTMLElement;
const lookUp = (v: Rendered) => action(v, "Look up");

describe("SelectionToolbar Look up", () => {
	// The bar does not know the selection's length: a word, a phrase or a passage all open the lookup drawer (LESE-292).
	it("is always enabled and looks the selection up", async () => {
		const onLookup = vi.fn();
		view = await mount(onLookup);
		expect(lookUp(view).getAttribute("aria-disabled")).toBeNull();
		await click(lookUp(view));
		expect(onLookup).toHaveBeenCalledOnce();
		expect(toastInfo).not.toHaveBeenCalled();
	});
});

describe("SelectionToolbar Copy", () => {
	it("offers Copy for an unsaved selection", async () => {
		const onCopy = vi.fn();
		view = await mount(noop, onCopy);
		await click(action(view, "Copy"));
		expect(onCopy).toHaveBeenCalledOnce();
	});
});
