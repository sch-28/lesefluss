import { AnimatedHeight } from "@lesefluss/ui/animated-height";
import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { EINK_CLASS } from "@lesefluss/ui/use-prefers-reduced-motion";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "../../test/render";
import { ConfirmDialog } from "../confirm-dialog";
import { Modal } from "../modal";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	document.body.innerHTML = "";
	document.documentElement.classList.remove(EINK_CLASS);
});

describe("a busy label (LESE-404)", () => {
	it("keeps the other label's width while it shows one", async () => {
		const button = (isBusy: boolean) => (
			<Button>
				<BusyLabel isBusy={isBusy} label="Delete account" busyLabel="Deleting…" />
			</Button>
		);
		view = await render(button(false));
		const label = () => view?.container.querySelector<HTMLElement>('[data-slot="busy-label"]');
		expect(view.getButton("Delete account")).toBeTruthy();
		expect(label()?.dataset.reserve).toBe("Deleting…");
		await view.rerender(button(true));
		expect(view.getButton("Deleting…")).toBeTruthy();
		expect(label()?.dataset.reserve).toBe("Delete account");
		expect(label()?.className).toContain("after:content-[attr(data-reserve)]");
		expect(label()?.className).toContain("after:invisible");
	});
});

describe("a dialog's height between steps (LESE-404)", () => {
	let observed: (() => void) | undefined;
	let contentHeight = 100;
	let boxHeight = 100;
	let animate: ReturnType<typeof vi.fn>;
	let clock = 0;

	beforeEach(() => {
		observed = undefined;
		contentHeight = 100;
		boxHeight = 100;
		clock = 0;
		vi.spyOn(performance, "now").mockImplementation(() => clock);
		vi.stubGlobal(
			"ResizeObserver",
			class {
				constructor(callback: () => void) {
					observed = callback;
				}
				observe() {}
				disconnect() {}
			},
		);
		vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
			this: HTMLElement,
		) {
			return this.dataset.slot === "animated-height" ? boxHeight : contentHeight;
		});
		animate = vi.fn(() => ({ cancel: vi.fn(), onfinish: null, oncancel: null }));
		HTMLElement.prototype.animate = animate as unknown as HTMLElement["animate"];
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		delete (HTMLElement.prototype as { animate?: unknown }).animate;
	});

	/** A step change, by default well apart from the one before. */
	const resize = (height: number, afterMs = 1000) => {
		clock += afterMs;
		contentHeight = height;
		observed?.();
	};

	it("glides from the old height to the new one when its content changes", async () => {
		view = await render(<AnimatedHeight>step</AnimatedHeight>);
		resize(240);
		expect(animate).toHaveBeenCalledWith(
			[{ height: "100px" }, { height: "240px" }],
			expect.objectContaining({ duration: expect.any(Number) }),
		);
		const box = view.container.querySelector<HTMLElement>('[data-slot="animated-height"]');
		expect(box?.style.overflow).toBe("clip");
		act(() => animate.mock.results[0]?.value.onfinish?.());
		expect(box?.style.overflow).toBe("");
	});

	it("starts a new glide from where the running one stands", async () => {
		view = await render(<AnimatedHeight>step</AnimatedHeight>);
		resize(240);
		boxHeight = 170;
		resize(60);
		expect(animate).toHaveBeenLastCalledWith(
			[{ height: "170px" }, { height: "60px" }],
			expect.anything(),
		);
	});

	it("follows a resize frame after frame at once, without a glide that would clip it", async () => {
		view = await render(<AnimatedHeight>step</AnimatedHeight>);
		resize(140);
		resize(160, 16);
		resize(180, 16);
		resize(200, 16);
		expect(animate).toHaveBeenCalledTimes(2);
		const box = view.container.querySelector<HTMLElement>('[data-slot="animated-height"]');
		expect(box?.style.overflow).toBe("");
	});

	it("glides through two quick steps, as a busy state then a fast server's next step", async () => {
		view = await render(<AnimatedHeight>step</AnimatedHeight>);
		resize(90);
		resize(240, 20);
		expect(animate).toHaveBeenCalledTimes(2);
	});

	it("does not move when the height stays", async () => {
		view = await render(<AnimatedHeight>step</AnimatedHeight>);
		resize(100);
		expect(animate).not.toHaveBeenCalled();
	});

	it("jumps without motion on e-ink", async () => {
		document.documentElement.classList.add(EINK_CLASS);
		view = await render(<AnimatedHeight>step</AnimatedHeight>);
		resize(240);
		expect(animate).not.toHaveBeenCalled();
	});

	it("carries a modal's buttons with its steps", async () => {
		view = await render(
			<Modal open onOpenChange={() => {}} title="Connect" footer={<Button>New code</Button>}>
				<p>step</p>
			</Modal>,
		);
		await flush();
		const box = document.querySelector('[data-slot="animated-height"]');
		expect(box?.textContent).toContain("step");
		expect(box?.textContent).toContain("New code");
	});

	it("carries a confirm's buttons below its text and options", async () => {
		view = await render(
			<ConfirmDialog open onOpenChange={() => {}} title="Delete?" description="Gone for good.">
				<label>
					<input type="checkbox" /> Also delete its books
				</label>
			</ConfirmDialog>,
		);
		await flush();
		const box = document.querySelector('[data-slot="animated-height"]');
		expect(box?.textContent).toContain("Gone for good.");
		expect(box?.textContent).toContain("Also delete its books");
		expect(box?.nextElementSibling?.getAttribute("data-slot")).toBe("alert-dialog-footer");
	});
});
