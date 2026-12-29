import { IconButton } from "@lesefluss/ui/icon-button";
import { cn } from "@lesefluss/ui/utils";
import { Redo2, Undo2 } from "lucide-react";
import type { PageDrawing } from "../pages/marks/page-drawing";

/** They take a press through the open colour popover, which would otherwise only close on it. */
const PRESS_THROUGH = "pointer-events-auto";

export function UndoRedo({ drawing, className }: { drawing: PageDrawing; className?: string }) {
	return (
		<>
			<IconButton
				aria-label="Undo"
				title="Undo"
				disabled={!drawing.canUndo}
				onClick={drawing.undo}
				className={cn(PRESS_THROUGH, className)}
				data-testid="draw-undo"
			>
				<Undo2 aria-hidden />
			</IconButton>
			<IconButton
				aria-label="Redo"
				title="Redo"
				disabled={!drawing.canRedo}
				onClick={drawing.redo}
				className={cn(PRESS_THROUGH, className)}
				data-testid="draw-redo"
			>
				<Redo2 aria-hidden />
			</IconButton>
		</>
	);
}
