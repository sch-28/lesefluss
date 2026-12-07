import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../test/render";
import { Modal } from "../modal";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	document.body.innerHTML = "";
	vi.restoreAllMocks();
});

const isMissingDescription = (args: unknown[]) =>
	args.some((arg) => String(arg).includes("Missing `Description`"));

describe("Modal description (LESE-310)", () => {
	it("opens without a description and without Radix's missing-description warning", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		view = await render(
			<Modal open onOpenChange={() => {}} title="Session">
				<p>body</p>
			</Modal>,
		);
		await flush();
		expect(warn.mock.calls.some(isMissingDescription)).toBe(false);
		expect(document.querySelector("[role=dialog]")?.hasAttribute("aria-describedby")).toBe(false);
	});

	it("still points the dialog at a description it has", async () => {
		view = await render(
			<Modal open onOpenChange={() => {}} title="Session" description="One sitting">
				<p>body</p>
			</Modal>,
		);
		await flush();
		const id = document.querySelector("[role=dialog]")?.getAttribute("aria-describedby");
		expect(id && document.getElementById(id)?.textContent).toBe("One sitting");
	});
});
