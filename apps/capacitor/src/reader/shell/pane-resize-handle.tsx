import { cn } from "@lesefluss/ui/utils";
import { type KeyboardEvent, type PointerEvent, useState } from "react";
import { clampPaneWidth, PANE_MAX_PX, PANE_MIN_PX } from "./reader-pane-prefs";

const KEY_STEP_PX = 20;
const PAST_LIMIT: Record<string, number> = { Home: PANE_MAX_PX, End: PANE_MIN_PX };

/** The pane's left edge: dragged, or moved with the arrow keys. */
export function PaneResizeHandle({
	widthPx,
	onDrag,
	onCommit,
}: {
	widthPx: number;
	onDrag: (widthPx: number | null) => void;
	onCommit: (widthPx: number) => void;
}) {
	const [from, setFrom] = useState<{ x: number; widthPx: number } | null>(null);
	const clamp = (px: number) => clampPaneWidth(px, window.innerWidth);
	const widthAt = (e: PointerEvent) => (from ? clamp(from.widthPx + from.x - e.clientX) : widthPx);
	const cancel = () => {
		setFrom(null);
		onDrag(null);
	};
	const onKeyDown = (e: KeyboardEvent) => {
		const step = { ArrowLeft: KEY_STEP_PX, ArrowRight: -KEY_STEP_PX }[e.key];
		const next = step === undefined ? PAST_LIMIT[e.key] : widthPx + step;
		if (next === undefined) return;
		e.preventDefault();
		onCommit(clamp(next));
	};
	return (
		// biome-ignore lint/a11y/useSemanticElements: a focusable separator is the window splitter pattern; <hr> takes no keys
		<div
			role="separator"
			tabIndex={0}
			aria-orientation="vertical"
			aria-label="Resize pane"
			aria-valuenow={widthPx}
			aria-valuemin={PANE_MIN_PX}
			aria-valuemax={clamp(PANE_MAX_PX)}
			className="group absolute inset-y-0 left-0 z-20 flex pointer-coarse:w-8 w-4 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center outline-none"
			onPointerDown={(e) => {
				if (e.button !== 0) return;
				e.currentTarget.setPointerCapture(e.pointerId);
				setFrom({ x: e.clientX, widthPx });
			}}
			onPointerMove={(e) => {
				if (from) onDrag(widthAt(e));
			}}
			onPointerUp={(e) => {
				if (!from) return;
				setFrom(null);
				onCommit(widthAt(e));
			}}
			onPointerCancel={cancel}
			onKeyDown={onKeyDown}
			data-testid="reader-pane-resize"
		>
			<span
				aria-hidden
				className={cn(
					"h-full w-px transition-colors group-hover:bg-primary group-focus-visible:w-1 group-focus-visible:bg-primary",
					from && "bg-primary",
				)}
			/>
			<span
				aria-hidden
				className="absolute h-8 w-1 rounded-full bg-muted-foreground transition-colors group-hover:bg-primary"
			/>
		</div>
	);
}
