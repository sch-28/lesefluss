import type { PositionController } from "../position/types";

/** `.reader-browse-strip`'s height in monochrome.css. */
export const BROWSE_STRIP_PX = 24;

/** A jump while browsing lands below the strip, which lies over the text's top. */
export const stripInset = (controller: Pick<PositionController, "browseAnchor">) => () =>
	controller.browseAnchor() ? BROWSE_STRIP_PX : 0;
