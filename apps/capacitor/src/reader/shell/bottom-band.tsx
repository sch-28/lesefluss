import type { ReactNode } from "react";

/**
 * The reader's bottom bar on a wide window: the chapter left, progress in the
 * middle, at most 720px, and what belongs to the moment on the right.
 */
export function BottomBand({
	left,
	center,
	right,
}: {
	left: ReactNode;
	center: ReactNode;
	right: ReactNode;
}) {
	return (
		<div className="reader-bottom-band" data-testid="reader-bottom-band">
			<div className="reader-progress-label reader-bottom-band-start">{left}</div>
			<div className="reader-bottom-band-center">{center}</div>
			<div className="reader-progress-label reader-bottom-band-end">{right}</div>
		</div>
	);
}
