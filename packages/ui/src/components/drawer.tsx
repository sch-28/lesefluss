import type * as React from "react";
import { Drawer as DrawerPrimitive } from "vaul";

import { ClosingContent, OverlayOpenProvider, useIsOverlayClosing } from "../lib/closing-content";
import { useOverlayBack, useOverlayOpen, useReleasePageOnClose } from "../lib/overlay-back";
import { keepOpenOnToast } from "../lib/toast-outside";
import { cn } from "../lib/utils";
import { SHEET_HEADER_CLASS, SHEET_SUBTITLE_CLASS, SHEET_TITLE_CLASS } from "./sheet-header";

declare global {
	interface Window {
		Capacitor?: { isNativePlatform?: () => boolean };
	}
}

/**
 * The native shell resizes the whole WebView when the keyboard opens
 * (`KeyboardResize.Native`), so vaul measures a layout viewport that has
 * already shrunk, memoises that as the drawer's natural height, and writes it
 * back as an inline height once the keyboard closes, stranding the sheet at
 * half size. The resize already keeps the drawer above the keyboard, so vaul's
 * repositioning has nothing to add there. Browsers still need it.
 *
 * `repositionInputs={false}` also switches off vaul's `usePreventScroll`, which
 * only ever acts on iOS. Targeting iOS means restoring background-scroll
 * prevention some other way.
 */
const isNativeShell = () =>
	typeof window !== "undefined" && window.Capacitor?.isNativePlatform?.() === true;

/** The `max-h-[85vh]` cap on bottom and top DrawerContent. */
const DRAWER_MAX_HEIGHT = 0.85;

/**
 * vaul offsets a snap point `s` by `(1 - s) * innerHeight`, as if the drawer
 * filled the screen, but DrawerContent is capped at 85vh, so raw values show
 * less than intended and anything below 1 cuts off the sheet's bottom. Takes
 * the share of the screen each snap point should show (1 = the whole sheet)
 * and returns vaul's values.
 */
function drawerSnapPoints(visible: number[]): number[] {
	return visible.map((v) => Math.min(1, v + 1 - DRAWER_MAX_HEIGHT));
}

function Drawer({
	repositionInputs,
	open,
	defaultOpen,
	onOpenChange,
	...props
}: React.ComponentProps<typeof DrawerPrimitive.Root>) {
	const [isOpen, setOpen] = useOverlayOpen(open, defaultOpen, onOpenChange);
	useOverlayBack(isOpen, () => setOpen(false), props.dismissible ?? true);
	useReleasePageOnClose(isOpen);
	// vaul dims only from the last snap point by default; every snap of ours is a modal sheet.
	const snapDim = props.snapPoints ? { fadeFromIndex: props.fadeFromIndex ?? 0 } : {};
	return (
		<OverlayOpenProvider value={isOpen}>
			<DrawerPrimitive.Root
				data-slot="drawer"
				repositionInputs={repositionInputs ?? !isNativeShell()}
				open={isOpen}
				onOpenChange={setOpen}
				{...props}
				{...(snapDim as object)}
			/>
		</OverlayOpenProvider>
	);
}

function DrawerTrigger({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Trigger>) {
	return <DrawerPrimitive.Trigger data-slot="drawer-trigger" {...props} />;
}

function DrawerPortal({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Portal>) {
	return <DrawerPrimitive.Portal data-slot="drawer-portal" {...props} />;
}

function DrawerClose({ ...props }: React.ComponentProps<typeof DrawerPrimitive.Close>) {
	return <DrawerPrimitive.Close data-slot="drawer-close" {...props} />;
}

function DrawerOverlay({
	className,
	...props
}: React.ComponentProps<typeof DrawerPrimitive.Overlay>) {
	return (
		<DrawerPrimitive.Overlay
			data-slot="drawer-overlay"
			className={cn(
				"data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:pointer-events-none! fixed inset-0 z-50 bg-black/30 data-[state=closed]:animate-out data-[state=open]:animate-in dark:bg-black/60",
				className,
			)}
			{...props}
		/>
	);
}

function DrawerContent({
	className,
	children,
	showHandle = true,
	...props
}: React.ComponentProps<typeof DrawerPrimitive.Content> & {
	showHandle?: boolean;
}) {
	const isClosing = useIsOverlayClosing();
	return (
		<DrawerPortal>
			<DrawerOverlay />
			<DrawerPrimitive.Content
				data-slot="drawer-content"
				inert={isClosing || undefined}
				className={cn(
					"group/drawer-content data-[state=closed]:pointer-events-none! fixed z-50 flex h-auto flex-col bg-popover text-popover-foreground outline-none",
					"data-[vaul-drawer-direction=bottom]:inset-x-0 data-[vaul-drawer-direction=bottom]:bottom-0 data-[vaul-drawer-direction=bottom]:mt-24 data-[vaul-drawer-direction=bottom]:max-h-[85vh] data-[vaul-drawer-direction=bottom]:rounded-t-2xl data-[vaul-drawer-direction=bottom]:pb-[var(--safe-bottom)]",
					// Desktop: a centered panel, never a full-width bottom drawer (LESE-185.14).
					// vaul's ::after overscroll fill (unlayered, so only `!` beats it) would paint a
					// strip below the floating panel.
					"md:data-[vaul-drawer-direction=bottom]:after:hidden!",
					"md:data-[vaul-drawer-direction=bottom]:bottom-6 md:data-[vaul-drawer-direction=bottom]:mx-auto md:data-[vaul-drawer-direction=bottom]:w-full md:data-[vaul-drawer-direction=bottom]:max-w-xl md:data-[vaul-drawer-direction=bottom]:rounded-2xl md:data-[vaul-drawer-direction=bottom]:shadow-2xl md:data-[vaul-drawer-direction=bottom]:ring-1 md:data-[vaul-drawer-direction=bottom]:ring-foreground/10",
					"data-[vaul-drawer-direction=top]:inset-x-0 data-[vaul-drawer-direction=top]:top-0 data-[vaul-drawer-direction=top]:mb-24 data-[vaul-drawer-direction=top]:max-h-[85vh] data-[vaul-drawer-direction=top]:rounded-b-2xl data-[vaul-drawer-direction=top]:pt-[var(--safe-top)]",
					"data-[vaul-drawer-direction=right]:inset-y-0 data-[vaul-drawer-direction=right]:right-0 data-[vaul-drawer-direction=right]:w-3/4 data-[vaul-drawer-direction=right]:border-border data-[vaul-drawer-direction=right]:border-l sm:data-[vaul-drawer-direction=right]:max-w-sm",
					"data-[vaul-drawer-direction=left]:inset-y-0 data-[vaul-drawer-direction=left]:left-0 data-[vaul-drawer-direction=left]:w-3/4 data-[vaul-drawer-direction=left]:border-border data-[vaul-drawer-direction=left]:border-r sm:data-[vaul-drawer-direction=left]:max-w-sm",
					className,
				)}
				{...props}
				onInteractOutside={keepOpenOnToast(props.onInteractOutside)}
			>
				{showHandle && (
					<div
						aria-hidden
						className="mx-auto mt-2 mb-1 hidden h-1.5 w-10 shrink-0 rounded-full bg-muted-foreground/30 group-data-[vaul-drawer-direction=top]/drawer-content:order-last group-data-[vaul-drawer-direction=top]/drawer-content:mt-1 group-data-[vaul-drawer-direction=top]/drawer-content:mb-2 group-data-[vaul-drawer-direction=bottom]/drawer-content:block group-data-[vaul-drawer-direction=top]/drawer-content:block"
					/>
				)}
				<ClosingContent>{children}</ClosingContent>
			</DrawerPrimitive.Content>
		</DrawerPortal>
	);
}

function DrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
	return <div data-slot="drawer-header" className={cn(SHEET_HEADER_CLASS, className)} {...props} />;
}

function DrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
	return (
		<div
			data-slot="drawer-footer"
			className={cn("mt-auto flex flex-col gap-2 p-4", className)}
			{...props}
		/>
	);
}

function DrawerTitle({ className, ...props }: React.ComponentProps<typeof DrawerPrimitive.Title>) {
	return (
		<DrawerPrimitive.Title
			data-slot="drawer-title"
			className={cn(SHEET_TITLE_CLASS, className)}
			{...props}
		/>
	);
}

function DrawerDescription({
	className,
	...props
}: React.ComponentProps<typeof DrawerPrimitive.Description>) {
	return (
		<DrawerPrimitive.Description
			data-slot="drawer-description"
			className={cn(SHEET_SUBTITLE_CLASS, className)}
			{...props}
		/>
	);
}

export {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerFooter,
	DrawerHeader,
	DrawerOverlay,
	DrawerPortal,
	DrawerTitle,
	DrawerTrigger,
	drawerSnapPoints,
};
