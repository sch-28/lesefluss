import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@lesefluss/ui/dialog";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import { useDesktopOverlay } from "../hooks/use-media-query";

type Props = {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: React.ReactNode;
	/** Beside the title, e.g. what the flow is for. */
	aside?: React.ReactNode;
	/** A control at the end of the title row, e.g. the button that starts what it sets. */
	action?: React.ReactNode;
	/** When false, neither a swipe, the backdrop nor Escape closes it. Default true. */
	dismissible?: boolean;
	snapPoints?: (number | string)[];
	/** Applies to the sheet only. */
	drawerClassName?: string;
	children: React.ReactNode;
};

/**
 * A flow larger than a menu: a bottom sheet on touch, a centred dialog on a wide
 * screen with a mouse (LESE-211.8). The children scroll inside either frame.
 */
export const SheetOrDialog: React.FC<Props> = ({
	open,
	onOpenChange,
	title,
	aside,
	action,
	dismissible = true,
	snapPoints,
	drawerClassName,
	children,
}) => {
	const isDesktop = useDesktopOverlay();

	if (isDesktop) {
		return (
			<Dialog open={open} onOpenChange={onOpenChange} dismissible={dismissible}>
				<DialogContent
					aria-describedby={undefined}
					showCloseButton={dismissible}
					onInteractOutside={(e) => {
						if (!dismissible) e.preventDefault();
					}}
					onEscapeKeyDown={(e) => {
						if (!dismissible) e.preventDefault();
					}}
					className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0"
				>
					<DialogHeader
						// A control in the row sits level with the close button.
						className={cn("gap-1 px-4 pr-12 pb-3 text-left", action ? "pt-3" : "pt-5")}
					>
						<div className="flex items-center justify-between gap-3 pr-1">
							<DialogTitle className="truncate leading-normal">{title}</DialogTitle>
							{action}
						</div>
						{aside && <div className="truncate text-muted-foreground text-xs">{aside}</div>}
					</DialogHeader>
					<div className="flex min-h-0 flex-1 flex-col">{children}</div>
				</DialogContent>
			</Dialog>
		);
	}

	return (
		<Drawer
			open={open}
			onOpenChange={onOpenChange}
			dismissible={dismissible}
			snapPoints={snapPoints}
		>
			<DrawerContent aria-describedby={undefined} className={drawerClassName}>
				<DrawerHeader
					className={cn(
						(aside || action) && "flex-row justify-between gap-3 text-left",
						aside && "items-baseline",
						action && "items-center",
					)}
				>
					<DrawerTitle className="truncate leading-normal">{title}</DrawerTitle>
					{aside && <span className="truncate text-muted-foreground text-xs">{aside}</span>}
					{action}
				</DrawerHeader>
				{children}
			</DrawerContent>
		</Drawer>
	);
};
