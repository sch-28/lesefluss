import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Rendered, render } from "../../../test/render";
import { PageCommentButton } from "../page-comment-button";

let view: Rendered | null = null;
afterEach(() => {
	view?.unmount();
	view = null;
});

describe("PageCommentButton", () => {
	it("is a visible, named control that arms and disarms placing", async () => {
		const toggle = vi.fn();
		view = await render(
			<PageCommentButton control={{ isPlacing: false, toggle }} disabled={false} />,
		);
		const button = view.getButton("Comment on a spot");
		expect(button.getAttribute("aria-pressed")).toBe("false");
		expect(button.disabled).toBe(false);
		await act(async () => button.click());
		expect(toggle).toHaveBeenCalledTimes(1);
		await view.rerender(
			<PageCommentButton control={{ isPlacing: true, toggle }} disabled={false} />,
		);
		expect(view.getButton("Comment on a spot").getAttribute("aria-pressed")).toBe("true");
	});

	it("is the spot focus returns to after the composer closes", async () => {
		view = await render(
			<PageCommentButton control={{ isPlacing: false, toggle: () => {} }} disabled={false} />,
		);
		expect(document.querySelector("[data-page-comment-button]")).toBe(
			view.getButton("Comment on a spot"),
		);
	});

	it("stays off until the page is ready", async () => {
		view = await render(
			<PageCommentButton control={{ isPlacing: false, toggle: () => {} }} disabled />,
		);
		expect(view.getButton("Comment on a spot").disabled).toBe(true);
	});
});
