import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@lesefluss/ui/drawer";
import { pushBackHandler } from "@lesefluss/ui/overlay-back";
import { Sheet, SheetContent, SheetTitle } from "@lesefluss/ui/sheet";
import type React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { flush, type Rendered, render } from "../../test/render";

let view: Rendered | undefined;
afterEach(() => {
	view?.unmount();
	view = undefined;
	document.body.innerHTML = "";
	document.body.style.pointerEvents = "";
});

type Overlay = (p: { open: boolean; title: string }) => React.ReactElement;

/** A changed animation name makes Radix keep the closing panel mounted, as the exit animation does in a browser. */
const exitAnimation = (open: boolean) => ({ animationName: open ? "enter" : "exit" });

const overlays: [string, Overlay, string][] = [
	[
		"Drawer",
		({ open, title }) => (
			<Drawer open={open} onOpenChange={() => {}}>
				<DrawerContent style={exitAnimation(open)}>
					<DrawerTitle>{title}</DrawerTitle>
				</DrawerContent>
			</Drawer>
		),
		"drawer",
	],
	[
		"Sheet",
		({ open, title }) => (
			<Sheet open={open} onOpenChange={() => {}}>
				<SheetContent aria-describedby={undefined} style={exitAnimation(open)}>
					<SheetTitle>{title}</SheetTitle>
				</SheetContent>
			</Sheet>
		),
		"sheet",
	],
	[
		"Dialog",
		({ open, title }) => (
			<Dialog open={open} onOpenChange={() => {}}>
				<DialogContent aria-describedby={undefined} style={exitAnimation(open)}>
					<DialogTitle>{title}</DialogTitle>
				</DialogContent>
			</Dialog>
		),
		"dialog",
	],
];

/**
 * The first tap after a sheet's Close did nothing: the page stayed inert until the
 * exit animation ended, and vaul never released it on a close through `open` (LESE-236).
 */
describe.each(overlays)("%s closed through open", (_, Overlay, slot) => {
	it("gives the page its taps back at once", async () => {
		view = await render(<Overlay open title="One" />);
		await flush();
		document.body.style.pointerEvents = "none";
		await view.rerender(<Overlay open={false} title="One" />);
		expect(document.body.style.pointerEvents).toBe("");
	});

	it("gives the page its taps back while its panel animates out", async () => {
		view = await render(<Overlay open title="One" />);
		await flush();
		await view.rerender(<Overlay open={false} title="One" />);
		expect(document.querySelector(`[data-slot="${slot}-content"]`)).not.toBeNull();
		expect(document.body.style.pointerEvents).toBe("");
	});

	it("gives the page its taps back while a page state such as browse holds back", async () => {
		const release = pushBackHandler(() => false);
		try {
			view = await render(<Overlay open title="One" />);
			await flush();
			document.body.style.pointerEvents = "none";
			await view.rerender(<Overlay open={false} title="One" />);
			expect(document.body.style.pointerEvents).toBe("");
		} finally {
			release();
		}
	});

	it("keeps the page inert while another overlay is still open", async () => {
		const both = (isFirstOpen: boolean) => (
			<>
				<Overlay open={isFirstOpen} title="One" />
				<Overlay open title="Two" />
			</>
		);
		view = await render(both(true));
		await flush();
		document.body.style.pointerEvents = "none";
		await view.rerender(both(false));
		expect(document.body.style.pointerEvents).toBe("none");
	});

	it("lets taps through its overlay and panel while they animate out", async () => {
		view = await render(<Overlay open title="One" />);
		await flush();
		for (const part of ["overlay", "content"]) {
			const el = document.querySelector(`[data-slot="${slot}-${part}"]`);
			expect(el?.className, part).toContain("data-[state=closed]:pointer-events-none!");
		}
	});
});
