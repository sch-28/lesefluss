import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@lesefluss/ui/drawer";
import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@lesefluss/ui/sheet";
import { act, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { render } from "../../test/render";

type Closed = (open: boolean) => void;

const OVERLAYS: Record<string, (onOpenChange: Closed) => ReactNode> = {
	popover: (onOpenChange) => (
		<Popover defaultOpen onOpenChange={onOpenChange}>
			<PopoverTrigger>Aa</PopoverTrigger>
			<PopoverContent>Appearance</PopoverContent>
		</Popover>
	),
	sheet: (onOpenChange) => (
		<Sheet defaultOpen onOpenChange={onOpenChange}>
			<SheetContent aria-describedby={undefined}>
				<SheetTitle>Appearance</SheetTitle>
			</SheetContent>
		</Sheet>
	),
	dialog: (onOpenChange) => (
		<Dialog defaultOpen onOpenChange={onOpenChange}>
			<DialogContent aria-describedby={undefined}>
				<DialogTitle>Appearance</DialogTitle>
			</DialogContent>
		</Dialog>
	),
	drawer: (onOpenChange) => (
		<Drawer defaultOpen onOpenChange={onOpenChange}>
			<DrawerContent aria-describedby={undefined}>
				<DrawerTitle>Appearance</DrawerTitle>
			</DrawerContent>
		</Drawer>
	),
};

function Page({ overlay }: { overlay: ReactNode }) {
	return (
		<>
			{overlay}
			<ol data-sonner-toaster>
				<li>
					<button type="button">Undo</button>
				</li>
			</ol>
			<p id="page-text">Page text</p>
		</>
	);
}

// Radix registers its outside listener a tick after opening.
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

const tap = async (el: Element) => {
	await act(async () => {
		el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		el.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
	});
	await settle();
};

describe.each(Object.keys(OVERLAYS))("a toast over an open %s", (kind) => {
	it("keeps it open when the toast's Undo is tapped", async () => {
		const onOpenChange = vi.fn();
		const view = await render(<Page overlay={OVERLAYS[kind](onOpenChange)} />);
		await settle();
		// biome-ignore lint/style/noNonNullAssertion: rendered above.
		await tap(document.querySelector("[data-sonner-toaster] button")!);
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
		view.unmount();
	});

	it("still closes it on a tap elsewhere", async () => {
		const onOpenChange = vi.fn();
		const view = await render(<Page overlay={OVERLAYS[kind](onOpenChange)} />);
		await settle();
		// biome-ignore lint/style/noNonNullAssertion: rendered above.
		await tap(document.querySelector("#page-text")!);
		expect(onOpenChange).toHaveBeenCalledWith(false);
		view.unmount();
	});
});
