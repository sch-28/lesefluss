import { cn } from "@lesefluss/ui/utils";
import { Fragment } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useTight } from "@/hooks/use-tight";
import { TOOL_GROUPS } from "../pages/marks/mark-model";
import { pageLabel as labelOf, spreadLabel } from "../pages/page-label";
import { DoneButton } from "./draw-header-actions";
import { StyleButton } from "./draw-style-button";
import { ToolButton, ToolSheet, type ToolsProps } from "./draw-tools";
import { DrawTurnButton, type DrawTurns } from "./draw-turns";
import { UndoRedo } from "./undo-redo";
import { useIsListTooTall } from "./use-is-list-too-tall";

/** `turns` is null in Scroll, where the pages are scrolled while drawing. */
type TurnsProps = { turns: DrawTurns | null; isRtl: boolean };

/** Too low for the rail's whole list of tools under the header: they would scroll with no sign of it. */
const LOW_WINDOW = "(max-height: 600px)";

/** Closer together in a low window, and no taller than a touch target there: large text would push the colour button out. */
const RAIL_PART =
	// ui-rules-allow: off-grid-spacing -- px: rem padding would grow with the text and push a button out of a low window
	"flex flex-col items-center gap-1 p-1 [@media(max-height:640px)]:gap-0 [@media(max-height:640px)]:p-[4px] [@media(max-height:640px)]:[&_button]:size-[44px]";

/**
 * A wide window's tools, down the pages' left side; a low one has the phone's tool sheet in their
 * place, and so does one where they do not fit at a large text size.
 */
export function DrawRail({
	drawing,
	hasText,
	turns,
	isRtl,
	pages: { shown, count },
}: ToolsProps & TurnsProps & { pages: { shown: readonly number[]; count: number } }) {
	const first = shown[0] ?? 0;
	const last = shown.at(-1) ?? first;
	const isPair = last > first;
	const isLowWindow = useMediaQuery(LOW_WINDOW);
	const { rail, isListTooTall } = useIsListTooTall(!isLowWindow, turns !== null);
	const isLow = isLowWindow || isListTooTall;
	return (
		<div
			ref={rail}
			role="toolbar"
			aria-label="Drawing tools"
			aria-orientation="vertical"
			className="absolute top-1/2 left-3 z-10 flex max-h-[calc(100%-24px)] -translate-y-1/2 flex-col rounded-2xl border border-border bg-background shadow-md"
			data-testid="draw-rail"
		>
			<div className={cn(RAIL_PART, "min-h-0 overflow-y-auto")}>
				{isLow && <ToolSheet drawing={drawing} hasText={hasText} isIconOnly />}
				{(isLow ? [] : TOOL_GROUPS).map((group) => (
					<Fragment key={group[0]}>
						{group.map((tool) => (
							<ToolButton key={tool} drawing={drawing} tool={tool} hasText={hasText} />
						))}
						<div aria-hidden className="my-0.5 h-px w-6 bg-border" />
					</Fragment>
				))}
				<StyleButton drawing={drawing} side="right" />
			</div>
			{turns && (
				<div className={cn(RAIL_PART, "shrink-0 border-border border-t")}>
					<DrawTurnButton turns={turns} by={-1} isRtl={isRtl} />
					<span className="sr-only">
						{isPair ? spreadLabel(first, last, count) : labelOf(first, count)}
					</span>
					{/* One line without the count: a second line would push the colour button out of a low window. */}
					<span
						aria-hidden
						className="-mx-1 whitespace-nowrap text-center text-muted-foreground text-xs tabular-nums"
						data-testid="draw-rail-page"
					>
						{isPair ? `${first + 1}–${last + 1}` : first + 1}
					</span>
					<DrawTurnButton turns={turns} by={1} isRtl={isRtl} />
				</div>
			)}
		</div>
	);
}

/** Icons grow with large text; in the dock they give that room back, down to a touch target. */
const SHRINKS = "min-w-[44px] shrink";

/**
 * A phone's tools in place of the page bar: tool, colour and width, undo, redo and Done, under a
 * row that turns the pages.
 */
export function DrawDock({
	drawing,
	hasText,
	turns,
	isRtl,
	pageLabel,
}: ToolsProps & TurnsProps & { pageLabel: string }) {
	const tools = useTight(drawing.style.tool);
	const [left, right] = isRtl ? ([1, -1] as const) : ([-1, 1] as const);
	return (
		<div
			ref={drawing.setDock}
			role="toolbar"
			aria-label="Drawing tools"
			className="border-border border-t bg-background"
			style={{ paddingBottom: "calc(var(--safe-bottom) + 4px)" }}
			data-toast-clear
			data-testid="draw-dock"
		>
			{turns && (
				<div className="flex items-center justify-between gap-2 px-2">
					<DrawTurnButton turns={turns} by={left} isRtl={isRtl} />
					<span className="text-muted-foreground text-sm tabular-nums">{pageLabel}</span>
					<DrawTurnButton turns={turns} by={right} isRtl={isRtl} />
				</div>
			)}
			<div
				ref={tools}
				// ui-rules-allow: off-grid-spacing -- px: rem spacing would grow with the text that has no room (LESE-432.5)
				className="group/dock flex items-center gap-1 px-2 pt-1 data-tight:gap-[4px] data-tight:px-[8px]"
			>
				<ToolSheet drawing={drawing} hasText={hasText} />
				<StyleButton drawing={drawing} side="top" className={SHRINKS} />
				<div className="flex-1" />
				<UndoRedo drawing={drawing} className={SHRINKS} />
				<DoneButton drawing={drawing} />
			</div>
		</div>
	);
}
