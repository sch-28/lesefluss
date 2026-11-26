import type { CSSProperties, ReactNode } from "react";
import { FullscreenFrame, type ReaderFullscreen } from "./fullscreen-frame";

/**
 * The reader's frame for every view: the header, the view, and the bars at its
 * foot. Where the bars can rest they lie over the view, else in the flow below it.
 * The strip lies over the view's top in a box of no height, so it moves no line.
 */
export function ChromeFrame({
	fullscreen,
	header,
	canRest,
	columnPx,
	bars,
	strip,
	children,
}: {
	fullscreen: ReaderFullscreen | null;
	header: ReactNode;
	canRest: boolean;
	columnPx: number;
	bars: ReactNode;
	strip: ReactNode;
	children: ReactNode;
}) {
	const column = { "--reader-column": `${columnPx}px` } as CSSProperties;
	return (
		<>
			<FullscreenFrame fullscreen={fullscreen}>{header}</FullscreenFrame>
			<div className="relative z-10 h-0" style={column}>
				{strip}
			</div>
			<div
				className={canRest ? "reader-nav-room relative flex min-h-0 flex-1 flex-col" : "contents"}
			>
				{children}
				<div className={canRest ? "absolute inset-x-0 bottom-0" : "relative"} style={column}>
					{bars}
				</div>
			</div>
		</>
	);
}
