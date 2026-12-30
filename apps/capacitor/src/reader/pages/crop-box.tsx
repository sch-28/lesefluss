import { createContext, type ReactNode, useContext } from "react";
import type { PageRect } from "./page-content";
import type { PageRenderer, PageSize } from "./page-renderer";

/** Marks the box that clips a trimmed page's overlay to the part shown. */
export const CROP_CLIP = "data-crop-clip";

/**
 * Whether `at` (client px) lies on the shown part of `element`'s page: a trimmed page's layers
 * span the whole page, past its trimmed edges into the next page's.
 */
export function isShownAt(element: Element, at: { x: number; y: number }): boolean {
	const clip = element.closest(`[${CROP_CLIP}]`);
	if (!clip) return true;
	const box = clip.getBoundingClientRect();
	return at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom;
}

/** Page `index`'s size before its border was trimmed, or its size where none was. */
export function wholeSize(renderer: PageRenderer, index: number): PageSize | null {
	const size = renderer.size(index);
	const crop = renderer.cropOf?.(index);
	return size && crop
		? { width: size.width / crop.width, height: size.height / crop.height }
		: size;
}

const WHOLE_PAGE: PageRect = { x: 0, y: 0, width: 1, height: 1 };
const ShownPart = createContext(WHOLE_PAGE);

/** The part of the page a trimmed page's layers show, in fractions of the whole page. */
export const useShownPart = () => useContext(ShownPart);

/** What lies on the whole page (`crop` its part shown), clipped to that part. */
export function CropBox({ crop, children }: { crop: PageRect | null; children: ReactNode }) {
	if (!crop) return children;
	return (
		// Clip, not hidden: focus scrolls a hidden box, which would move the marks off their page.
		<div className="absolute inset-0 overflow-clip" {...{ [CROP_CLIP]: "" }}>
			<div
				className="absolute"
				style={{
					left: `${(-crop.x / crop.width) * 100}%`,
					top: `${(-crop.y / crop.height) * 100}%`,
					width: `${100 / crop.width}%`,
					height: `${100 / crop.height}%`,
				}}
			>
				<ShownPart.Provider value={crop}>{children}</ShownPart.Provider>
			</div>
		</div>
	);
}
