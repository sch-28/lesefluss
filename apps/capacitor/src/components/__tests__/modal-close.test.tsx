import { afterEach, describe, expect, it, vi } from "vitest";
import { click, flush, type Rendered, render } from "../../test/render";
import { Modal } from "../modal";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	document.body.innerHTML = "";
});

const titleBar = () => document.querySelector<HTMLElement>('[data-testid="modal-title-bar"]');
const closeIn = (el: ParentNode | null) =>
	[...(el?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Close");

describe("Modal close X (LESE-376)", () => {
	it("keeps the X in the sticky title bar, outside the scrolling body, and closes with it", async () => {
		const onOpenChange = vi.fn();
		view = await render(
			<Modal open onOpenChange={onOpenChange} title="Share">
				<p>body</p>
			</Modal>,
		);
		await flush();
		expect(titleBar()?.className).toContain("sticky");
		expect(titleBar()?.textContent).toContain("Share");
		const x = closeIn(titleBar());
		expect(x).toBeTruthy();
		expect(document.querySelectorAll("[role=dialog] button")).toHaveLength(1);
		await click(x as HTMLElement);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("shows no X on a modal that can't be dismissed", async () => {
		view = await render(
			<Modal open onOpenChange={() => {}} title="Saving" dismissable={false}>
				<p>body</p>
			</Modal>,
		);
		await flush();
		expect(titleBar()).toBeTruthy();
		expect(closeIn(document)).toBeUndefined();
	});
});
