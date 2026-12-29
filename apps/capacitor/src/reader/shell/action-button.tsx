import { IconButton } from "@lesefluss/ui/icon-button";
import { cn } from "@lesefluss/ui/utils";
import type { Ref } from "react";
import { withKey } from "@/commands/keys";
import { useCommandKey } from "@/commands/registry";
import type { ReaderAction } from "./action-list";

/** One action as a header icon. */
export function ActionButton({
	action,
	isExpanded,
	ref,
}: {
	action: ReaderAction;
	isExpanded?: boolean;
	ref?: Ref<HTMLButtonElement>;
}) {
	const key = useCommandKey(action.commandId ?? "");
	const { label, icon: Icon, isPressed } = action;
	if (action.isHeld) return <span aria-hidden className="size-11 shrink-0" />;
	// Shrinks only where Aa and a pinned icon are wider than the row: a small phone at 200% text.
	return (
		<IconButton
			ref={ref}
			aria-label={label}
			title={withKey(action.hint ?? label, key)}
			aria-pressed={isPressed}
			aria-expanded={isExpanded}
			disabled={action.disabled}
			className={cn("min-w-0 shrink", action.isActive && "text-primary")}
			onClick={action.onSelect}
			data-testid={action.testId}
			data-reader-action={action.id}
			data-active={action.isActive || undefined}
		>
			{Icon ? (
				<Icon className={isPressed && action.isActive ? "fill-current" : undefined} />
			) : (
				<span aria-hidden className="font-semibold text-base leading-none">
					Aa
				</span>
			)}
			{/* Android names a toggle by its text and drops aria-label. */}
			{isPressed !== undefined && <span className="sr-only">{label}</span>}
		</IconButton>
	);
}
