import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@lesefluss/ui/alert-dialog";
import { AnimatedHeight } from "@lesefluss/ui/animated-height";
import type React from "react";

export type ConfirmDialogVariant = "confirm" | "info";

export interface ConfirmDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	description?: string;
	confirmLabel?: string;
	cancelLabel?: string;
	destructive?: boolean;
	variant?: ConfirmDialogVariant;
	onConfirm?: () => void;
	/** Between the description and the buttons, e.g. an option the action takes. */
	children?: React.ReactNode;
	onCloseAutoFocus?: (event: Event) => void;
}

export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
	open,
	onOpenChange,
	title,
	description,
	confirmLabel,
	cancelLabel = "Cancel",
	destructive,
	variant = "confirm",
	onConfirm,
	children,
	onCloseAutoFocus,
}) => {
	const isInfo = variant === "info";
	const action = confirmLabel ?? (isInfo ? "OK" : "Confirm");
	return (
		<AlertDialog open={open} onOpenChange={onOpenChange}>
			<AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
				<AnimatedHeight className="grid gap-4">
					<AlertDialogHeader>
						<AlertDialogTitle>{title}</AlertDialogTitle>
						{/* `whitespace-pre-line` so a description can list items on their own
						    lines; single-sentence callers are unaffected. */}
						{description && (
							<AlertDialogDescription className="whitespace-pre-line">
								{description}
							</AlertDialogDescription>
						)}
					</AlertDialogHeader>
					{children}
				</AnimatedHeight>
				<AlertDialogFooter>
					{!isInfo && <AlertDialogCancel>{cancelLabel}</AlertDialogCancel>}
					<AlertDialogAction onClick={onConfirm} variant={destructive ? "destructive" : "default"}>
						{action}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
};
