import { Button } from "@lesefluss/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { IconButton } from "@lesefluss/ui/icon-button";
import { cn } from "@lesefluss/ui/utils";
import {
	Brush,
	Circle,
	Eraser,
	type LucideIcon,
	MousePointer2,
	MoveUpRight,
	Pen,
	Square,
	Type,
} from "lucide-react";
import { Fragment, useState } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useTight } from "@/hooks/use-tight";
import { type DrawTool, TOOL_GROUPS } from "../pages/marks/mark-model";
import type { PageDrawing } from "../pages/marks/page-drawing";
import { pageLabel as labelOf, spreadLabel } from "../pages/page-label";
import { DoneButton } from "./draw-header-actions";
import { StyleButton } from "./draw-style-button";
import { DrawTurnButton, type DrawTurns } from "./draw-turns";
import { UndoRedo } from "./undo-redo";

// The Marker draws freehand; Highlight (selection bar, Highlighter icon) marks a PDF's text.
const markerHint = (hasText: boolean) =>
	`Marker draws see-through strokes.${hasText ? " To highlight text, select it outside drawing." : ""}`;
const TOOLS: Record<DrawTool, { label: string; Icon: LucideIcon }> = {
	select: { label: "Select", Icon: MousePointer2 },
	pen: { label: "Pen", Icon: Pen },
	highlighter: { label: "Marker", Icon: Brush },
	eraser: { label: "Eraser", Icon: Eraser },
	rect: { label: "Rectangle", Icon: Square },
	ellipse: { label: "Circle", Icon: Circle },
	arrow: { label: "Arrow", Icon: MoveUpRight },
	text: { label: "Note", Icon: Type },
};
/** `hasText`: the pages have text to select, so the Marker's hint points to Highlight. */
type ToolsProps = { drawing: PageDrawing; hasText: boolean };
/** `turns` is null in Scroll, where the pages are scrolled while drawing. */
type TurnsProps = { turns: DrawTurns | null; isRtl: boolean };

function ToolButton({ drawing, tool, hasText }: ToolsProps & { tool: DrawTool }) {
	const { label, Icon } = TOOLS[tool];
	return (
		<IconButton
			aria-label={label}
			title={tool === "highlighter" ? markerHint(hasText) : label}
			aria-pressed={drawing.style.tool === tool}
			onClick={() => drawing.setStyle({ tool })}
			className="aria-pressed:bg-muted aria-pressed:text-foreground aria-pressed:ring-2 aria-pressed:ring-foreground/60"
			data-testid={`draw-tool-${tool}`}
		>
			<Icon aria-hidden />
		</IconButton>
	);
}

/** Too low for the rail's whole list of tools under the header: they would scroll with no sign of it. */
const LOW_WINDOW = "(max-height: 600px)";
/** Closer together in a low window, and no taller than a touch target there: large text would push the colour button out. */
const RAIL_PART =
	"flex flex-col items-center gap-1 p-1 [@media(max-height:640px)]:gap-0 [@media(max-height:640px)]:[&_button]:size-[44px]";

/**
 * A wide window's tools, down the pages' left side; a low one has the phone's tool sheet in their
 * place. Where they scroll at a large text size, the page turns stay in view.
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
	const isLow = useMediaQuery(LOW_WINDOW);
	return (
		<div
			role="toolbar"
			aria-label="Drawing tools"
			aria-orientation="vertical"
			className="absolute top-1/2 left-3 z-10 flex max-h-[calc(100%-1.5rem)] -translate-y-1/2 flex-col rounded-2xl border border-border bg-background shadow-md"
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

/** The tool in use; the tools open in a sheet, all eight too many for a popover. */
function ToolSheet({
	drawing,
	hasText,
	isIconOnly = false,
}: ToolsProps & { isIconOnly?: boolean }) {
	const [isOpen, setOpen] = useState(false);
	const grid = useTight();
	const { label, Icon } = TOOLS[drawing.style.tool];
	return (
		<>
			{isIconOnly ? (
				<IconButton
					aria-label={`Tool: ${label}`}
					title={`Tool: ${label}`}
					className="bg-muted ring-2 ring-foreground/60"
					onClick={() => setOpen(true)}
					data-testid="draw-tool"
				>
					<Icon aria-hidden />
				</IconButton>
			) : (
				<Button
					variant="outline"
					aria-label={`Tool: ${label}`}
					className="group-data-tight/dock:w-[44px] group-data-tight/dock:px-0!"
					onClick={() => setOpen(true)}
					data-testid="draw-tool"
				>
					<Icon aria-hidden data-icon="inline-start" />
					<span className="group-data-tight/dock:hidden">{label}</span>
				</Button>
			)}
			<Drawer open={isOpen} onOpenChange={setOpen}>
				<DrawerContent aria-describedby={undefined} data-testid="draw-tool-sheet">
					<DrawerHeader>
						<DrawerTitle>Tool</DrawerTitle>
					</DrawerHeader>
					<div ref={grid} className="grid grid-cols-4 gap-2 px-4 pb-3 data-tight:grid-cols-2">
						{TOOL_GROUPS.flat().map((tool) => {
							const { label, Icon } = TOOLS[tool];
							return (
								<Button
									key={tool}
									variant="ghost"
									aria-pressed={drawing.style.tool === tool}
									onClick={() => {
										drawing.setStyle({ tool });
										setOpen(false);
									}}
									className="h-auto min-h-16 flex-col gap-1 px-1 py-2 aria-pressed:bg-muted aria-pressed:ring-2 aria-pressed:ring-foreground/60"
									data-testid={`draw-tool-${tool}`}
								>
									<Icon aria-hidden />
									{label}
								</Button>
							);
						})}
					</div>
					<p className="m-0 px-4 pb-[calc(var(--safe-bottom)+16px)] text-muted-foreground text-sm">
						{markerHint(hasText)}
					</p>
				</DrawerContent>
			</Drawer>
		</>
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
