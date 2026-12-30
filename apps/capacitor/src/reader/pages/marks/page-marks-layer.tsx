import type { PageRotation } from "@lesefluss/core";
import { memo, useSyncExternalStore } from "react";
import { useIsOnDarkPaper } from "../dark-paper";
import type { PageSize } from "../page-renderer";
import { MARKS_SURFACE } from "./draw-surface";
import { marksBox, strokePath } from "./mark-coords";
import { MARK_UNITS, type MarkShape, markHex, type PageMark, strokeWidthOf } from "./mark-model";
import { arrowPath, ellipseOf, rectPath } from "./mark-shapes";
import { usePageDrawingContext } from "./page-drawing";
import { PageNotes } from "./page-notes";

type Box = ReturnType<typeof marksBox>;

function Shape({ shape, rotation, box }: { shape: MarkShape; rotation: PageRotation; box: Box }) {
	const isMarker = shape.kind === "highlighter";
	const isOnDarkPaper = useIsOnDarkPaper();
	const strokeWidth = (strokeWidthOf(shape.kind, shape.width) * box.pageWidth) / MARK_UNITS;
	const look = {
		fill: "none",
		stroke: markHex(shape.color, { isOnDarkPaper }),
		strokeOpacity: isMarker ? 0.4 : 1,
		strokeWidth,
		strokeLinecap: isMarker ? ("butt" as const) : ("round" as const),
		strokeLinejoin: "round" as const,
		// Multiplied over dark paper a marker would not show; screen is the same mix turned light.
		style: isMarker
			? { mixBlendMode: isOnDarkPaper ? ("screen" as const) : ("multiply" as const) }
			: undefined,
	};
	switch (shape.kind) {
		case "pen":
		case "highlighter":
			return <path d={strokePath(shape.geom.pts, rotation, box.height)} {...look} />;
		case "rect":
			return <path d={rectPath(shape.geom, rotation, box.height)} {...look} />;
		case "ellipse":
			return <ellipse {...ellipseOf(shape.geom, rotation, box.height)} {...look} />;
		case "arrow":
			return <path d={arrowPath(shape.geom, rotation, box.height, strokeWidth)} {...look} />;
		case "text":
			return null;
	}
}

const Shapes = memo(function Shapes({
	marks,
	rotation,
	box,
}: {
	marks: readonly PageMark[];
	rotation: PageRotation;
	box: Box;
}) {
	return marks.map((mark) => <Shape key={mark.id} shape={mark} rotation={rotation} box={box} />);
});

/**
 * A page's marks, drawn over its pixels below its words, links and pins, stretched over the page.
 * It takes no pointer but its picked mark's buttons and the note being written: the tools'
 * presses reach it through the view's own pointers.
 */
export function PageMarksLayer({
	index,
	size,
	isCopy = false,
}: {
	index: number;
	/** The page's shape as shown; null while it is not known. */
	size: PageSize | null;
	/** A turn's copy of the page: it shows the marks but takes no press. */
	isCopy?: boolean;
}) {
	const drawing = usePageDrawingContext();
	const store = drawing?.marks;
	const isActive = !!drawing?.isOn && !isCopy;
	useSyncExternalStore(store?.subscribe ?? noSubscribe, () => store?.version() ?? 0);
	const live = useSyncExternalStore(store?.subscribeLive ?? noSubscribe, () => {
		const live = store?.live();
		return isActive && live?.page === index ? live : null;
	});
	if (!drawing || !size || size.width <= 0 || size.height <= 0) return null;
	const kept = drawing.isHidden ? NONE : drawing.marks.marksOn(index);
	const marks = live?.hides.size ? kept.filter((mark) => !live.hides.has(mark.id)) : kept;
	const box = marksBox(size.height / size.width, drawing.rotation);
	return (
		<div
			{...(isCopy ? {} : { [MARKS_SURFACE]: index })}
			data-testid="page-marks"
			className="pointer-events-none absolute inset-0"
		>
			<svg
				aria-hidden="true"
				className="absolute inset-0 size-full"
				viewBox={`0 0 ${box.width} ${box.height}`}
				preserveAspectRatio="none"
			>
				<Shapes marks={marks} rotation={drawing.rotation} box={box} />
				{live?.shape && <Shape shape={live.shape} rotation={drawing.rotation} box={box} />}
			</svg>
			<PageNotes
				index={index}
				marks={marks}
				live={live?.shape ?? null}
				rotation={drawing.rotation}
				drawing={isActive ? drawing : null}
			/>
		</div>
	);
}

const NONE: readonly PageMark[] = [];
const noSubscribe = () => () => {};
