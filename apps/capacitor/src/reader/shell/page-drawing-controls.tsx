import { Button } from "@lesefluss/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { IconButton } from "@lesefluss/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
import {
	Brush,
	Check,
	Circle,
	Eraser,
	Eye,
	EyeOff,
	type LucideIcon,
	MousePointer2,
	MoveUpRight,
	Pen,
	Redo2,
	Square,
	Type,
	Undo2,
} from "lucide-react";
import { Fragment, useState } from "react";
import { useElementWidth } from "@/hooks/use-element-width";
import { WIDE_MIN_PX } from "@/reader/layouts/reader-geometry";
import type { PageMarkColor, PageMarkWidth } from "@/services/db/schema";
import {
	type DrawTool,
	MARK_COLOR_KEYS,
	MARK_COLORS,
	MARK_WIDTHS,
	TOOL_GROUPS,
} from "../pages/marks/mark-model";
import type { PageDrawing } from "../pages/marks/page-drawing";

// The Marker draws freehand; Highlight (selection bar, Highlighter icon) marks a PDF's text.
const MARKER_HINT =
	"Marker draws see-through strokes. To highlight text, select it outside drawing.";
const TOOLS: Record<DrawTool, { label: string; Icon: LucideIcon; title?: string }> = {
	select: { label: "Select", Icon: MousePointer2 },
	pen: { label: "Pen", Icon: Pen },
	highlighter: { label: "Marker", Icon: Brush, title: MARKER_HINT },
	eraser: { label: "Eraser", Icon: Eraser },
	rect: { label: "Rectangle", Icon: Square },
	ellipse: { label: "Circle", Icon: Circle },
	arrow: { label: "Arrow", Icon: MoveUpRight },
	text: { label: "Text", Icon: Type },
};
const COLOR_LABELS: Record<PageMarkColor, string> = {
	yellow: "Yellow",
	green: "Green",
	blue: "Blue",
	pink: "Pink",
};
const WIDTH_LABELS: Record<PageMarkWidth, string> = {
	thin: "Thin",
	medium: "Medium",
	thick: "Thick",
};
const WIDTH_PX: Record<PageMarkWidth, number> = { thin: 2, medium: 4, thick: 8 };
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

function UndoRedo({ drawing }: { drawing: PageDrawing }) {
	return (
		<>
			<IconButton
				aria-label="Undo"
				title="Undo"
				disabled={!drawing.canUndo}
				onClick={drawing.undo}
				data-testid="draw-undo"
			>
				<Undo2 aria-hidden />
			</IconButton>
			<IconButton
				aria-label="Redo"
				title="Redo"
				disabled={!drawing.canRedo}
				onClick={drawing.redo}
				data-testid="draw-redo"
			>
				<Redo2 aria-hidden />
			</IconButton>
		</>
	);
}

function DoneButton({ drawing }: { drawing: PageDrawing }) {
	return (
		<Button onClick={drawing.done} data-testid="draw-done">
			<Check aria-hidden data-icon="inline-start" />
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
				aria-pressed={drawing.isHidden}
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

function ColourDot({ color }: { color: PageMarkColor }) {
	return (
		<span
			aria-hidden
			className="inline-block size-5 rounded-full ring-1 ring-foreground/20"
			style={{ background: MARK_COLORS[color] }}
		/>
	);
}

function StylePicker({ drawing }: { drawing: PageDrawing }) {
	const { color, width } = drawing.style;
	return (
		<div className="flex flex-col gap-3">
			<fieldset className="flex gap-1">
				<legend className="sr-only">Colour</legend>
				{MARK_COLOR_KEYS.map((key) => (
					<IconButton
						key={key}
						aria-label={COLOR_LABELS[key]}
						aria-pressed={key === color}
						onClick={() => drawing.setStyle({ color: key })}
						className="aria-pressed:bg-muted aria-pressed:ring-2 aria-pressed:ring-foreground/60"
						data-testid={`draw-color-${key}`}
					>
						<ColourDot color={key} />
					</IconButton>
				))}
			</fieldset>
			<fieldset className="flex gap-1">
				<legend className="sr-only">Width</legend>
				{MARK_WIDTHS.map((key) => (
					<IconButton
						key={key}
						aria-label={WIDTH_LABELS[key]}
						aria-pressed={key === width}
						onClick={() => drawing.setStyle({ width: key })}
						className="aria-pressed:bg-muted aria-pressed:ring-2 aria-pressed:ring-foreground/60"
						data-testid={`draw-width-${key}`}
					>
						<span
							aria-hidden
							className="block w-5 rounded-full bg-foreground"
							style={{ height: WIDTH_PX[key] }}
						/>
					</IconButton>
				))}
			</fieldset>
		</div>
	);
}

function StyleButton({
	drawing,
	side,
	className,
}: {
	drawing: PageDrawing;
	side: "top" | "right";
	className?: string;
}) {
	const { color, width } = drawing.style;
	const label = `Colour and width: ${COLOR_LABELS[color]}, ${WIDTH_LABELS[width].toLowerCase()}`;
	return (
		<Popover>
			<PopoverTrigger asChild>
				<IconButton aria-label={label} title={label} className={className} data-testid="draw-style">
					<ColourDot color={color} />
				</IconButton>
			</PopoverTrigger>
			<PopoverContent side={side} align="center" sideOffset={8} className="w-auto p-2">
				<StylePicker drawing={drawing} />
			</PopoverContent>
		</Popover>
	);
}

function ToolButton({ drawing, tool }: { drawing: PageDrawing; tool: DrawTool }) {
	const { label, Icon, title } = TOOLS[tool];
	return (
		<IconButton
			aria-label={label}
			title={title ?? label}
			aria-pressed={drawing.style.tool === tool}
			onClick={() => drawing.setStyle({ tool })}
			className="aria-pressed:bg-muted aria-pressed:text-foreground"
			data-testid={`draw-tool-${tool}`}
		>
			<Icon aria-hidden />
		</IconButton>
	);
}

/** A wide window's tools, down the pages' left side. */
export function DrawRail({ drawing }: { drawing: PageDrawing }) {
	return (
		<div
			role="toolbar"
			aria-label="Drawing tools"
			aria-orientation="vertical"
			className="absolute top-1/2 left-3 z-10 flex max-h-[calc(100%-1.5rem)] -translate-y-1/2 flex-col items-center gap-1 overflow-y-auto rounded-2xl border border-border bg-background p-1 shadow-md"
			data-testid="draw-rail"
		>
			{TOOL_GROUPS.map((group) => (
				<Fragment key={group[0]}>
					{group.map((tool) => (
						<ToolButton key={tool} drawing={drawing} tool={tool} />
					))}
					<div aria-hidden className="my-0.5 h-px w-6 bg-border" />
				</Fragment>
			))}
			<StyleButton drawing={drawing} side="right" />
		</div>
	);
}

/** A phone's tool chip: the tools open in a sheet, all eight too many for a popover. */
function ToolSheet({ drawing }: { drawing: PageDrawing }) {
	const [isOpen, setOpen] = useState(false);
	const { label, Icon } = TOOLS[drawing.style.tool];
	return (
		<>
			<Button
				variant="outline"
				aria-label={`Tool: ${label}`}
				onClick={() => setOpen(true)}
				data-testid="draw-tool"
			>
				<Icon aria-hidden data-icon="inline-start" />
				{label}
			</Button>
			<Drawer open={isOpen} onOpenChange={setOpen}>
				<DrawerContent aria-describedby={undefined} data-testid="draw-tool-sheet">
					<DrawerHeader>
						<DrawerTitle>Tool</DrawerTitle>
					</DrawerHeader>
					<div className="grid grid-cols-4 gap-2 px-4 pb-3">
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
									className="h-auto min-h-16 flex-col gap-1 py-2 aria-pressed:bg-muted aria-pressed:ring-2 aria-pressed:ring-foreground/60"
									data-testid={`draw-tool-${tool}`}
								>
									<Icon aria-hidden />
									{label}
								</Button>
							);
						})}
					</div>
					<p className="m-0 px-4 pb-[calc(var(--safe-bottom)+16px)] text-muted-foreground text-sm">
						{MARKER_HINT}
					</p>
				</DrawerContent>
			</Drawer>
		</>
	);
}

/** A phone's tools in place of the page bar: tool, colour and width, undo, redo and Done. */
export function DrawDock({ drawing }: { drawing: PageDrawing }) {
	return (
		<div
			role="toolbar"
			aria-label="Drawing tools"
			className="flex items-center gap-1 border-border border-t bg-background px-2 pt-1"
			style={{ paddingBottom: "calc(var(--safe-bottom) + 4px)" }}
			data-testid="draw-dock"
		>
			<ToolSheet drawing={drawing} />
			<StyleButton drawing={drawing} side="top" />
			<div className="flex-1" />
			<UndoRedo drawing={drawing} />
			<DoneButton drawing={drawing} />
		</div>
	);
}
