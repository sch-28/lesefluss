import { cn } from "../lib/utils";

/**
 * A button label that switches to its busy text in place: the wider of the two sets the
 * width, so the button and its neighbours stay put while it works (LESE-404).
 */
function BusyLabel({
	isBusy,
	label,
	busyLabel,
	className,
}: {
	isBusy: boolean;
	label: string;
	busyLabel: string;
	className?: string;
}) {
	return (
		<span
			data-slot="busy-label"
			data-reserve={isBusy ? label : busyLabel}
			className={cn(
				"inline-grid justify-items-center after:invisible after:content-[attr(data-reserve)] *:[grid-area:1/1] after:[grid-area:1/1]",
				className,
			)}
		>
			<span>{isBusy ? busyLabel : label}</span>
		</span>
	);
}

export { BusyLabel };
