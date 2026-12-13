import { IconButton } from "@lesefluss/ui/icon-button";
import { ChevronLeft, ChevronRight } from "lucide-react";

/** Visible with a mouse; on touch the outer thirds turn, so the buttons stay for TalkBack only. */
export function TurnButton({
	side,
	isLeft,
	disabled,
	onClick,
	isHidden = false,
}: {
	side: "previous" | "next";
	isLeft: boolean;
	disabled: boolean;
	onClick: () => void;
	isHidden?: boolean;
}) {
	const Icon = isLeft ? ChevronLeft : ChevronRight;
	return (
		<IconButton
			aria-label={side === "previous" ? "Previous page" : "Next page"}
			title={side === "previous" ? "Previous page" : "Next page"}
			disabled={disabled}
			onClick={onClick}
			className={`absolute top-1/2 z-3 -translate-y-1/2 ${isLeft ? "left-1" : "right-1"} pointer-coarse:sr-only ${isHidden ? "hidden" : ""}`}
		>
			<Icon />
		</IconButton>
	);
}
