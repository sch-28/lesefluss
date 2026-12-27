import { IconButton } from "@lesefluss/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "@lesefluss/ui/popover";
import type { PageMarkColor, PageMarkWidth } from "@/services/db/schema";
import { MARK_COLOR_KEYS, MARK_COLORS, MARK_WIDTHS } from "../pages/marks/mark-model";
import type { PageDrawing } from "../pages/marks/page-drawing";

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
			<fieldset className="flex flex-wrap gap-1">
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
			<fieldset className="flex flex-wrap gap-1">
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

/** The colour and width in use; opens their picker. */
export function StyleButton({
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
		// Modal, so the press on the page that closes it draws nothing.
		<Popover modal>
			<PopoverTrigger asChild>
				<IconButton aria-label={label} title={label} className={className} data-testid="draw-style">
					<ColourDot color={color} />
				</IconButton>
			</PopoverTrigger>
			<PopoverContent
				side={side}
				align="center"
				sideOffset={8}
				className="w-auto max-w-[calc(100vw-1rem)] p-2"
			>
				<StylePicker drawing={drawing} />
			</PopoverContent>
		</Popover>
	);
}
