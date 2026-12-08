import { cn } from "@lesefluss/ui/utils";
import { Check } from "lucide-react";
import type React from "react";

/** The round check a card shows while selecting, the same on books and series. */
export const SelectionPip: React.FC<{ selected: boolean; className?: string }> = ({
	selected,
	className,
}) => (
	<span
		className={cn(
			"flex size-5 shrink-0 items-center justify-center rounded-full border",
			selected
				? "border-primary bg-primary text-primary-foreground"
				: "border-border bg-background",
			className,
		)}
	>
		{selected && <Check className="size-3.5" />}
	</span>
);
