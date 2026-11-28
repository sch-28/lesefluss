import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@lesefluss/ui/dialog";
import type React from "react";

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
	return (
		<Dialog open={open} onOpenChange={onOpenChange} dismissible={dismissable}>
			<DialogContent
				showCloseButton={dismissable}
				// Without a description Radix warns unless the reference is cleared outright.
				{...(!description && { "aria-describedby": undefined })}
				onOpenAutoFocus={onOpenAutoFocus}
				onInteractOutside={(e) => {
					if (!dismissable) e.preventDefault();
				}}
				onEscapeKeyDown={(e) => {
					if (!dismissable) e.preventDefault();
				}}
				className={contentClassName}
			>
				<DialogHeader>
					<DialogTitle>{title}</DialogTitle>
					{description && <DialogDescription>{description}</DialogDescription>}
				</DialogHeader>
				<div className="flex flex-col gap-3">{children}</div>
				{footer && <DialogFooter>{footer}</DialogFooter>}
			</DialogContent>
		</Dialog>
	);
};
