import { cn } from "@lesefluss/ui/utils";
import { ChevronDown } from "lucide-react";
import type React from "react";

type Props = Omit<React.ComponentProps<"button">, "value" | "children"> & {
	/** The picked value; null shows the placeholder in the muted colour. */
	value: React.ReactNode | null;
	placeholder: string;
	/** Before the chevron: a code, a "from file" chip. */
	trailing?: React.ReactNode;
};

/** The one look every picker field in a form shares: a field-sized box with a chevron. */
export const PickerTrigger: React.FC<Props> = ({
	value,
	placeholder,
	trailing,
	className,
	...props
}) => (
	<button
		type="button"
		{...props}
		className={cn(
			"flex min-h-8 w-full min-w-0 items-center gap-1 rounded-lg border border-input bg-transparent py-1 ps-3 pe-2 text-left text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 md:text-sm dark:bg-input/30",
			className,
		)}
	>
		{/* Wraps rather than truncates: at a large text size a cut value is unreadable. The tight chevron end leaves a language name room at 200 %. */}
		<span className={cn("min-w-0 flex-1 break-words", value === null && "text-muted-foreground")}>
			{value ?? placeholder}
		</span>
		{trailing}
		<ChevronDown className="size-4 shrink-0 text-muted-foreground" />
	</button>
);
