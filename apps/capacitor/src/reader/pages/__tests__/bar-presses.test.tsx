import { Drawer, DrawerContent, DrawerTitle } from "@lesefluss/ui/drawer";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { flush, type Rendered, render } from "@/test/render";
import { markBarPress, pagePressesOnly } from "../bar-presses";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
});

const pointer = (target: Element, type: string) =>
	act(async () => {
		target.dispatchEvent(
			new PointerEvent(type, { bubbles: true, isPrimary: true, button: 0, pointerId: 1 }),
		);
	});

describe("the selection bar's presses on a page", () => {
	it("a press in the bar's portalled drawer is not the page's, and a tap outside the drawer still closes it", async () => {
		const page = {
			onPointerDown: vi.fn(),
			onPointerMove: vi.fn(),
			onPointerUp: vi.fn(),
			onPointerCancel: vi.fn(),
		};
		const onOpenChange = vi.fn();
		view = await render(
			<div data-testid="page" {...pagePressesOnly(page)}>
				<div
					className="contents"
					onPointerDown={markBarPress}
					onPointerMove={markBarPress}
					onPointerUp={markBarPress}
					onPointerCancel={markBarPress}
				>
					<Drawer open onOpenChange={onOpenChange}>
						<DrawerContent>
							<DrawerTitle>word</DrawerTitle>
							<p data-testid="definition">a meaning</p>
						</DrawerContent>
					</Drawer>
				</div>
			</div>,
		);
		await flush();
		const definition = document.querySelector("[data-testid=definition]") as HTMLElement;
		await pointer(definition, "pointerdown");
		await pointer(definition, "pointerup");
		expect(page.onPointerDown).not.toHaveBeenCalled();
		expect(page.onPointerUp).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();

		const overlay = document.querySelector("[data-vaul-overlay]") as HTMLElement;
		await pointer(overlay, "pointerdown");
		await pointer(overlay, "pointerup");
		await act(async () => overlay.click());
		expect(onOpenChange).toHaveBeenCalledWith(false);

		await pointer(view.container.querySelector("[data-testid=page]") as HTMLElement, "pointerdown");
		expect(page.onPointerDown).toHaveBeenCalledTimes(1);
	});
});
