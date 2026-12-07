import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "@lesefluss/ui/alert-dialog";
import { Dialog, DialogContent, DialogTitle } from "@lesefluss/ui/dialog";
import { Drawer, DrawerContent, DrawerTitle } from "@lesefluss/ui/drawer";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from "@lesefluss/ui/dropdown-menu";
import { pushBackHandler } from "@lesefluss/ui/overlay-back";
import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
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

const WITH_BACKDROP = ["overlay", "content"];
const PANEL_ONLY = ["content"];

const overlays: [string, Overlay, string, string[]][] = [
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
		WITH_BACKDROP,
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
		WITH_BACKDROP,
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
		WITH_BACKDROP,
	],
	[
		"AlertDialog",
		({ open, title }) => (
			<AlertDialog open={open} onOpenChange={() => {}}>
				<AlertDialogContent aria-describedby={undefined} style={exitAnimation(open)}>
					<AlertDialogTitle>{title}</AlertDialogTitle>
				</AlertDialogContent>
			</AlertDialog>
		),
		"alert-dialog",
		WITH_BACKDROP,
	],
	[
		"DropdownMenu",
		({ open, title }) => (
			<DropdownMenu open={open} onOpenChange={() => {}}>
				<DropdownMenuTrigger>{title}</DropdownMenuTrigger>
				<DropdownMenuContent style={exitAnimation(open)}>{title}</DropdownMenuContent>
			</DropdownMenu>
		),
		"dropdown-menu",
		PANEL_ONLY,
	],
];

/**
 * The first tap after a sheet's Close did nothing: the page stayed inert until the
 * exit animation ended, and vaul never released it on a close through `open` (LESE-236).
 */
describe.each(overlays)("%s closed through open", (_, Overlay, slot, parts) => {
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
		for (const part of parts) {
			const el = document.querySelector(`[data-slot="${slot}-${part}"]`);
			expect(el?.className, part).toContain("data-[state=closed]:pointer-events-none!");
		}
	});
});

/** A popover never makes the page inert; only its closing panel could still catch a tap. */
describe("Popover closed through open", () => {
	it("lets taps through its panel while it animates out", async () => {
		view = await render(
			<Popover open onOpenChange={() => {}}>
				<PopoverTrigger>One</PopoverTrigger>
				<PopoverContent>One</PopoverContent>
			</Popover>,
		);
		await flush();
		const el = document.querySelector('[data-slot="popover-content"]');
		expect(el?.className).toContain("data-[state=closed]:pointer-events-none!");
	});
});
