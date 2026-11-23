/**
 * Whether the progress bar rests as a thin line. RSVP keeps it open, and so does a
 * spread: page mode reserves its strip anyway, so it covers no text.
 */
export const isProgressCollapsed = (bar: {
	isShown: boolean;
	isRsvp: boolean;
	isSpread: boolean;
}) => !bar.isShown && !bar.isRsvp && !bar.isSpread;
