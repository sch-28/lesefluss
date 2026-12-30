import { Button } from "@lesefluss/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@lesefluss/ui/drawer";
import { IconButton } from "@lesefluss/ui/icon-button";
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
import { useState } from "react";
import { useTight } from "@/hooks/use-tight";
import { type DrawTool, TOOL_GROUPS } from "../pages/marks/mark-model";
import type { PageDrawing } from "../pages/marks/page-drawing";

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
export type ToolsProps = { drawing: PageDrawing; hasText: boolean };

export function ToolButton({ drawing, tool, hasText }: ToolsProps & { tool: DrawTool }) {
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

/** The tool in use; the tools open in a sheet, all eight too many for a popover. */
export function ToolSheet({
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
					<div className="flex min-h-0 flex-col overflow-y-auto">
						<div
							ref={grid}
							className="grid shrink-0 grid-cols-4 gap-2 px-4 pt-1 pb-3 data-tight:grid-cols-2"
						>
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
					</div>
				</DrawerContent>
			</Drawer>
		</>
	);
}
