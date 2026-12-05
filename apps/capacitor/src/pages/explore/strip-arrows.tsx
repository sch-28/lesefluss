import { Button } from "@lesefluss/ui/button";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type React from "react";
import type { StripEdges } from "./strip-scroll";

type Props = { label: string; edges: StripEdges; onScroll: (direction: 1 | -1) => void };

/** The pair of arrows that page a strip for a mouse, each disabled at its end. */
export const StripArrows: React.FC<Props> = ({ label, edges, onScroll }) => (
	<div className="flex shrink-0 items-center gap-1">
		<Button
			variant="ghost"
			size="icon-sm"
			onClick={() => onScroll(-1)}
			disabled={edges.atStart}
			aria-label={`Scroll ${label} left`}
		>
			<ChevronLeft />
		</Button>
		<Button
			variant="ghost"
			size="icon-sm"
			onClick={() => onScroll(1)}
			disabled={edges.atEnd}
			aria-label={`Scroll ${label} right`}
		>
			<ChevronRight />
		</Button>
	</div>
);

const EDGE =
	"pointer-events-none absolute inset-y-0 flex items-center from-background to-transparent";

/**
 * Arrows over a chip row's own ends, each shown only while the row goes on that way.
 * Wrap the row in a `relative` box; the fade keeps the arrow off the chips under it.
 */
export const StripEdgeArrows: React.FC<Props> = ({ label, edges, onScroll }) => (
	<>
		{!edges.atStart && (
			<div className={`${EDGE} left-0 bg-gradient-to-r pr-6`}>
				<Button
					variant="ghost"
					size="icon-sm"
					className="pointer-events-auto"
					onClick={() => onScroll(-1)}
					aria-label={`Scroll ${label} left`}
				>
					<ChevronLeft />
				</Button>
			</div>
		)}
		{!edges.atEnd && (
			<div className={`${EDGE} right-0 bg-gradient-to-l pl-6`}>
				<Button
					variant="ghost"
					size="icon-sm"
					className="pointer-events-auto"
					onClick={() => onScroll(1)}
					aria-label={`Scroll ${label} right`}
				>
					<ChevronRight />
				</Button>
			</div>
		)}
	</>
);
