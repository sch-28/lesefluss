import { cn } from "@lesefluss/ui/utils";
import { Loader2 } from "lucide-react";
import type React from "react";

/**
 * Holds a loading card's place at its loaded height, so nothing below it moves
 * when the data arrives. A card returns null only for a final "nothing to
 * show", decided after it loaded.
 */
export function ReservedCard({
	isPending,
	height,
	shape,
	className,
	children,
}: {
	isPending: boolean;
	/** The card's loaded height (px, or a CSS length), margins excluded: pass those as className. */
	height?: number | string;
	/**
	 * The loaded card itself, drawn hidden under the spinner: its height then follows the
	 * width and the text size as the loaded card's does, where a fixed `height` cannot.
	 */
	shape?: React.ReactNode;
	className?: string;
	children?: React.ReactNode;
}) {
	if (!isPending) return children ?? null;
	const spinner = (
		<Loader2 aria-hidden="true" className="size-8 animate-spin text-muted-foreground" />
	);
	if (shape) {
		return (
			<div
				role="status"
				aria-label="Loading"
				data-testid="reserved-card"
				className={cn("relative", className)}
			>
				<div aria-hidden="true" inert className="invisible">
					{shape}
				</div>
				<div className="absolute inset-0 flex items-center justify-center">{spinner}</div>
			</div>
		);
	}
	return (
		<div
			role="status"
			aria-label="Loading"
			data-testid="reserved-card"
			className={cn("flex items-center justify-center", className)}
			style={{ height }}
		>
			{spinner}
		</div>
	);
}
