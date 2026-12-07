import { X } from "lucide-react";
import type { ReactNode } from "react";
import { PageContainer } from "./page-container";

/** A link or action inside a notice's text; the ::before stretches its tap target past the line. */
export const NOTICE_ACTION_CLASS =
	"relative font-medium text-primary underline-offset-4 before:absolute before:-inset-x-1 before:-inset-y-3 before:content-[''] hover:underline disabled:opacity-60";

export function NoticeAction({
	onClick,
	disabled,
	children,
}: {
	onClick: () => void;
	disabled?: boolean;
	children: ReactNode;
}) {
	return (
		<button type="button" onClick={onClick} disabled={disabled} className={NOTICE_ACTION_CLASS}>
			{children}
		</button>
	);
}

/** A dismissible strip above the library: full-bleed tint, its text on the grid's column. */
export function NoticeBar({
	icon,
	children,
	onDismiss,
	role,
}: {
	icon?: ReactNode;
	children: ReactNode;
	onDismiss: () => void;
	role?: "status";
}) {
	return (
		<div role={role} className="border-border border-b bg-muted/60 text-sm">
			<PageContainer width="grid" className="flex items-start gap-3 px-4 py-3">
				{icon}
				<span className="flex-1 text-muted-foreground">{children}</span>
				<button
					type="button"
					onClick={onDismiss}
					aria-label="Dismiss"
					className="-my-2 -mr-2 inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
				>
					<X className="size-4" />
				</button>
			</PageContainer>
		</div>
	);
}
