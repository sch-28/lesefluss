/**
 * A line sits on the top edge when it is at most 4px below it (the settle rule
 * takes the first word at or below the edge, so a cut line hands the position
 * to the next one) or up to 2px above it (fractional line heights against
 * whole-pixel scrollTop).
 */
export const isOnTopEdge = (offset: number) => offset >= -2 && offset < 4;
