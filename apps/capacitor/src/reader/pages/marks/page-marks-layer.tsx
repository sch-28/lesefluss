import type { PageRotation } from "@lesefluss/core";
import { memo, useSyncExternalStore } from "react";
import type { PageMarkColor, PageMarkKind, PageMarkWidth } from "@/services/db/schema";
import type { PageSize } from "../page-renderer";
import { marksBox, strokePath } from "./mark-coords";
import { MARK_COLORS, MARK_UNITS, type PageMark, strokeWidthOf } from "./mark-model";
import type { MarksStore } from "./marks-store";
import { usePageDrawing } from "./page-drawing";

/** Where a stroke's page is found under a pointer: the marks layer is on every drawn page. */
export const MARKS_SURFACE = "data-marks-surface";

function Stroke({
	kind,
	color,
	width,
	pts,
	rotation,
	box,
}: {
	kind: PageMarkKind;
	color: PageMarkColor;
	width: PageMarkWidth;
	pts: readonly number[];
	rotation: PageRotation;
	box: ReturnType<typeof marksBox>;
}) {
	const isMarker = kind === "highlighter";
	return (
		<path
			d={strokePath(pts, rotation, box.height)}
			fill="none"
			stroke={MARK_COLORS[color]}
			strokeOpacity={isMarker ? 0.4 : 1}
			strokeWidth={(strokeWidthOf(kind, width) * box.pageWidth) / MARK_UNITS}
			strokeLinecap={isMarker ? "butt" : "round"}
			strokeLinejoin="round"
			style={isMarker ? { mixBlendMode: "multiply" } : undefined}
		/>
	);
}

const Marks = memo(function Marks({
	marks,
	rotation,
	box,
}: {
	marks: readonly PageMark[];
	rotation: PageRotation;
	box: ReturnType<typeof marksBox>;
}) {
	return marks.map((mark) => (
		<Stroke key={mark.id} {...mark} pts={mark.geom.pts} rotation={rotation} box={box} />
	));
});

function LiveStroke({
	store,
	index,
	rotation,
	box,
}: {
	store: MarksStore;
	index: number;
	rotation: PageRotation;
	box: ReturnType<typeof marksBox>;
}) {
	const live = useSyncExternalStore(store.subscribeLive, () => {
		const stroke = store.live();
		return stroke?.page === index ? stroke : null;
	});
	if (!live) return null;
	const { tool, color, width } = live.style;
	return (
		<Stroke kind={tool} color={color} width={width} pts={live.pts} rotation={rotation} box={box} />
	);
}

/**
 * A page's marks, drawn over its pixels below its words, links and pins, stretched over the page.
 * It takes no pointer: a stroke reaches it through the view's own pointers.
 */
export function PageMarksLayer({
	index,
	size,
	isCopy = false,
}: {
	index: number;
	/** The page's shape as shown; null while it is not known. */
	size: PageSize | null;
	/** A turn's copy of the page: it shows the marks but takes no stroke. */
	isCopy?: boolean;
}) {
	const drawing = usePageDrawing();
	const store = drawing?.marks;
	useSyncExternalStore(store?.subscribe ?? noSubscribe, () => store?.version() ?? 0);
	if (!drawing || !store || !size || size.width <= 0 || size.height <= 0) return null;
	const marks = drawing.isHidden ? [] : store.marksOn(index);
	if (!drawing.isOn && marks.length === 0) return null;
	const box = marksBox(size.height / size.width, drawing.rotation);
	return (
		<svg
			aria-hidden="true"
			{...(isCopy ? {} : { [MARKS_SURFACE]: index })}
			data-testid="page-marks"
			className="pointer-events-none absolute inset-0 size-full"
			viewBox={`0 0 ${box.width} ${box.height}`}
			preserveAspectRatio="none"
		>
			<Marks marks={marks} rotation={drawing.rotation} box={box} />
			{drawing.isOn && !isCopy && (
				<LiveStroke store={store} index={index} rotation={drawing.rotation} box={box} />
			)}
		</svg>
	);
}

const noSubscribe = () => () => {};
