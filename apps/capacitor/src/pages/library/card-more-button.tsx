import { cn } from "@lesefluss/ui/utils";
import { MoreHorizontal } from "lucide-react";
import type React from "react";

type Props = { title: string; onMenu: () => void; className?: string };

/**
 * The per-book menu's own button, since a long press now selects. A sibling of
 * the card's button, not inside it: a button cannot hold another. Always shown
 * on touch screens, on hover or focus where there is a mouse. The ::before makes
 * the 28px dot a 44px target; its border keeps it apart from a cover of the
 * background's own colour, such as a white page in the light theme.
 */
const CardMoreButton: React.FC<Props> = ({ title, onMenu, className }) => (
	<button
		type="button"
		aria-label={`More for ${title}`}
		onClick={onMenu}
		className={cn(
			"relative flex size-7 items-center justify-center rounded-full border border-border bg-background/80 text-foreground shadow-sm outline-none backdrop-blur-sm before:absolute before:-inset-2 before:content-[''] focus-visible:ring-3 focus-visible:ring-ring/50",
			className,
		)}
	>
		<MoreHorizontal className="size-4" />
	</button>
);

export default CardMoreButton;
