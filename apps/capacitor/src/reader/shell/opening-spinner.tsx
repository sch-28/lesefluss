import { LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { useLate } from "../pages/use-late";

let spinnerLeftAt = Number.NEGATIVE_INFINITY;

/**
 * Opening pages: nothing for a quick open, a spinner once it takes long enough to notice.
 * Pinned to the window's middle, and a spinner taking over from one that just left shows
 * at once, so the opening steps hand over one loader instead of two.
 */
export function OpeningSpinner() {
	const [isCarried] = useState(() => performance.now() - spinnerLeftAt < 250);
	const isLate = useLate(true) || isCarried;
	useEffect(() => {
		if (!isLate) return;
		return () => {
			spinnerLeftAt = performance.now();
		};
	}, [isLate]);
	return isLate ? (
		<LoaderCircle
			aria-label="Opening pages"
			className="pointer-events-none fixed top-1/2 left-1/2 size-8 -translate-x-1/2 -translate-y-1/2 animate-spin text-muted-foreground"
			data-testid="opening-spinner"
		/>
	) : null;
}
