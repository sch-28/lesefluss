import type { ReactNode } from "react";
import { AmbienceCue } from "./ambience-cue";
import { ChromeStrip, columnStyle } from "./chrome-strip";
import { FullscreenFrame, type ReaderFullscreen } from "./fullscreen-frame";

/** The reader's frame for every view: the header, the view, and the bars, which lie over the view's
 *  foot where they can rest. The strip spans the header's column, over a PDF's page column the wider. */
export function ChromeFrame({
	fullscreen,
	header,
	canRest,
	columnPx,
	stripColumnPx = columnPx,
	bars,
	strip,
	footer,
	pane,
	paneRoomPx = 0,
	children,
}: {
	fullscreen: ReaderFullscreen | null;
	header: ReactNode;
	canRest: boolean;
	columnPx: number;
	stripColumnPx?: number;
	bars: ReactNode;
	strip: ReactNode;
	/** Below the bars. */
	footer?: ReactNode;
	/** Beside the view and its bars, under the header: in the frameless desktop window that is the title bar. */
	pane?: ReactNode;
	paneRoomPx?: number;
	children: ReactNode;
}) {
	const barsColumn = columnStyle(columnPx);
	return (
		<>
			<FullscreenFrame fullscreen={fullscreen} paneRoomPx={paneRoomPx}>
				{header}
			</FullscreenFrame>
			{/* Always there, so a pane coming or going never mounts the view again. */}
			<div className="flex min-h-0 flex-1">
				{/* min-w-0: the page layout sets its own width in px, which would keep the column from shrinking. */}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					<ChromeStrip columnPx={stripColumnPx}>{strip}</ChromeStrip>
					<div
						className={
							canRest ? "reader-nav-room relative flex min-h-0 flex-1 flex-col" : "contents"
						}
					>
						{children}
						<AmbienceCue isHeaderHidden={!!fullscreen?.hidesHeader} />
						<div
							className={canRest ? "absolute inset-x-0 bottom-0" : "relative"}
							style={barsColumn}
						>
							{bars}
						</div>
					</div>
					{footer}
				</div>
				{pane}
			</div>
		</>
	);
}
