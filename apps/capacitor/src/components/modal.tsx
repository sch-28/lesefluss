import { AnimatedHeight } from "@lesefluss/ui/animated-height";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
} from "@lesefluss/ui/dialog";
import { cn } from "@lesefluss/ui/utils";
import { XIcon } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";

export interface ModalProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	children: React.ReactNode;
	footer?: React.ReactNode;
	/** When false, suppresses backdrop/escape dismiss. Default true. */
	dismissable?: boolean;
	contentClassName?: string;
	onOpenAutoFocus?: (e: Event) => void;
}

export const Modal: React.FC<ModalProps> = ({
	open,
	onOpenChange,
	title,
	description,
	children,
	footer,
	dismissable = true,
	contentClassName,
	onOpenAutoFocus,
}) => {
	const [isScrolled, setScrolled] = useState(false);
	useEffect(() => {
		if (!open) setScrolled(false);
	}, [open]);
	return (
		<Dialog open={open} onOpenChange={onOpenChange} dismissible={dismissable}>
			<DialogContent
				showCloseButton={false}
				// Without a description Radix warns unless the reference is cleared outright.
				{...(!description && { "aria-describedby": undefined })}
				onOpenAutoFocus={onOpenAutoFocus}
				onInteractOutside={(e) => {
					if (!dismissable) e.preventDefault();
				}}
				onEscapeKeyDown={(e) => {
					if (!dismissable) e.preventDefault();
				}}
				onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}
				// Flex, not grid: a sticky child of a grid stays inside its own row.
				className={cn("flex flex-col", contentClassName)}
			>
				<div
					// The border is always there, so the divider showing up never moves the content.
					className={cn(
						"sticky -top-6 z-10 -mx-6 -mt-6 shrink-0 border-b bg-popover px-6 pt-6 pb-2",
						isScrolled ? "border-border" : "border-transparent",
					)}
					data-testid="modal-title-bar"
					data-scrolled={isScrolled || undefined}
				>
					<DialogTitle className="px-8 text-center sm:px-0 sm:pr-8 sm:text-left">
						{title}
					</DialogTitle>
					{dismissable && (
						<DialogClose className="absolute top-4 right-4 -m-3 rounded-xs p-3 opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
							<XIcon className="size-5" />
							<span className="sr-only">Close</span>
						</DialogClose>
					)}
				</div>
				{description && (
					<DialogDescription className="-mt-4 shrink-0 text-center sm:text-left">
						{description}
					</DialogDescription>
				)}
				<AnimatedHeight className="flex flex-col gap-4">
					<div className="flex flex-col gap-3">{children}</div>
					{footer && <DialogFooter>{footer}</DialogFooter>}
				</AnimatedHeight>
			</DialogContent>
		</Dialog>
	);
};
