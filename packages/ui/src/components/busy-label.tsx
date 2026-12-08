import { Loader2 } from "lucide-react";
import { cn } from "../lib/utils";

/**
 * A button label that switches to its busy text in place: the wider of the two sets the
 * width, so the button and its neighbours stay put while it works (LESE-404). With
 * `hasSpinner` the busy text leads with a spinner, and the reserve keeps room for it.
 */
function BusyLabel({
	isBusy,
	label,
	busyLabel,
	hasSpinner = false,
	className,
}: {
	isBusy: boolean;
	label: string;
	busyLabel: string;
	hasSpinner?: boolean;
	className?: string;
}) {
	return (
		<span
			data-slot="busy-label"
			data-reserve={isBusy ? label : busyLabel}
			className={cn(
				"inline-grid justify-items-center after:invisible after:content-[attr(data-reserve)] *:[grid-area:1/1] after:[grid-area:1/1]",
				// The spinner's size-4 plus the gap-2 beside it.
				hasSpinner && !isBusy && "after:pl-6",
				className,
			)}
		>
			{isBusy && hasSpinner ? (
				<span className="inline-flex items-center gap-2">
					<Loader2 aria-hidden className="size-4 animate-spin" />
					{busyLabel}
				</span>
			) : (
				<span>{isBusy ? busyLabel : label}</span>
			)}
		</span>
	);
}

export { BusyLabel };
