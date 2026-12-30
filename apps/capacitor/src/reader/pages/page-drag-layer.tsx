import type { CSSProperties } from "react";
import type { PageFit } from "@/services/page-fit";
import { CropBox, wholeSize } from "./crop-box";
import { fitPage } from "./layout/fit";
import { shownParts } from "./layout/shown-parts";
import { spreadSize } from "./layout/spread-plan";
import { PageMarksLayer } from "./marks/page-marks-layer";
import { PageFrame } from "./page-frame";
import { pageLabel } from "./page-label";
import type { PageLook } from "./page-look";
import type { PageRenderer, PageSize } from "./page-renderer";
import { FIT_ZOOM, offsetOf } from "./page-zoom";
import type { PageState } from "./render-scheduler";

/** The pages a turn under the finger brings in, at their fit, as they will show once it completes. */
export function PageDragLayer({
	renderer,
	pages,
	box,
	fit,
	style,
	stateAt,
	isEink,
	look,
}: {
	renderer: PageRenderer;
	/** Left to right on screen. */
	pages: readonly number[];
	box: PageSize;
	fit: PageFit;
	style: CSSProperties;
	stateAt: (index: number) => PageState;
	isEink: boolean;
	look?: PageLook;
}) {
	const sizes = pages.map((index) => renderer.size(index));
	const known = sizes.every((size) => size !== null) ? (sizes as PageSize[]) : null;
	const spread = known && spreadSize(known);
	const fitted = spread ? fitPage(spread.size, box, fit, pages.length) : null;
	const isFitted = fitted !== null && Number.isFinite(fitted.scale);
	const base = isFitted ? fitted : box;
	const parts = shownParts(
		pages,
		base,
		isFitted && spread ? { spread, scale: fitted.scale } : null,
	);
	const at = offsetOf(FIT_ZOOM, { base, box });
	return (
		// The stage's box, inside the view's padding; no background, so the page below shows around this one.
		<div aria-hidden className="absolute inset-x-4 inset-y-3" style={style}>
			<div
				className="absolute top-0 left-0 flex"
				style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
			>
				{parts.map((part) => (
					<PageFrame
						key={part.index}
						size={{ width: part.width, height: part.height }}
						state={stateAt(part.index)}
						label={pageLabel(part.index, renderer.pageCount)}
						isEink={isEink}
						look={look}
						onRetry={() => {}}
						onReadAsText={null}
						isTurnCopy
						overlay={
							<CropBox crop={renderer.cropOf?.(part.index) ?? null}>
								<PageMarksLayer index={part.index} size={wholeSize(renderer, part.index)} isCopy />
							</CropBox>
						}
					/>
				))}
			</div>
		</div>
	);
}
