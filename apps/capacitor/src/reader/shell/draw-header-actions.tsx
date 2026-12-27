import { Button } from "@lesefluss/ui/button";
import { IconButton } from "@lesefluss/ui/icon-button";
import { Check, Eye, EyeOff, Pen, Redo2, Undo2 } from "lucide-react";
import { useElementWidth } from "@/hooks/use-element-width";
import { WIDE_MIN_PX } from "@/reader/layouts/reader-geometry";
import type { PageDrawing } from "../pages/marks/page-drawing";

const WINDOW = { current: document.documentElement };

/** The header's pen: it turns the pages into a surface to draw on. */
export function DrawStartButton({
	drawing,
	disabled,
}: {
	drawing: PageDrawing;
	disabled: boolean;
}) {
	return (
		<IconButton
			aria-label="Draw on pages"
			title="Draw on pages"
			disabled={disabled}
			onClick={drawing.start}
			data-testid="draw-start"
		>
			<Pen aria-hidden />
		</IconButton>
	);
}

export function UndoRedo({ drawing, className }: { drawing: PageDrawing; className?: string }) {
	return (
		<>
			<IconButton
				aria-label="Undo"
				title="Undo"
				disabled={!drawing.canUndo}
				onClick={drawing.undo}
				className={className}
				data-testid="draw-undo"
			>
				<Undo2 aria-hidden />
			</IconButton>
			<IconButton
				aria-label="Redo"
				title="Redo"
				disabled={!drawing.canRedo}
				onClick={drawing.redo}
				className={className}
				data-testid="draw-redo"
			>
				<Redo2 aria-hidden />
			</IconButton>
		</>
	);
}

export function DoneButton({ drawing }: { drawing: PageDrawing }) {
	return (
		<Button onClick={drawing.done} data-testid="draw-done">
			<Check aria-hidden data-icon="inline-start" className="group-data-tight/dock:hidden" />
			Done
		</Button>
	);
}

/** The header while drawing: hiding the drawings, and on a wide window undo, redo and Done. */
export function DrawHeaderActions({ drawing }: { drawing: PageDrawing }) {
	const isWide = useElementWidth(WINDOW) >= WIDE_MIN_PX;
	const label = `${drawing.isHidden ? "Show" : "Hide"} drawings on all your devices`;
	return (
		<>
			<IconButton
				aria-label={label}
				title={label}
				onClick={drawing.toggleHidden}
				data-testid="draw-hide"
			>
				{drawing.isHidden ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
			</IconButton>
			{isWide && (
				<>
					<UndoRedo drawing={drawing} />
					<DoneButton drawing={drawing} />
				</>
			)}
		</>
	);
}
