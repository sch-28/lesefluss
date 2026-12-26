import type { CSSProperties, ReactNode } from "react";

export const columnStyle = (px: number) => ({ "--reader-column": `${px}px` }) as CSSProperties;

/** The strip over the view's top, in a box of no height so it moves no line; spans `columnPx`. */
export function ChromeStrip({ columnPx, children }: { columnPx: number; children: ReactNode }) {
	return (
		<div className="relative z-10 h-0" style={columnStyle(columnPx)}>
			{children}
		</div>
	);
}
