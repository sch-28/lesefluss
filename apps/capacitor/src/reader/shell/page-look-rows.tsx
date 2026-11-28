import { PAGE_ADJUSTMENTS, type PageColours } from "@lesefluss/core";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { Slider } from "@lesefluss/ui/slider";
import { Contrast, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect } from "react";
import { useTheme } from "@/contexts/theme-context";
import type { Book } from "@/services/db/schema";
import type { PageLook } from "../pages/page-look";
import { type LookOptions, previewOf, previewPageLook, usePageLook } from "./use-page-look";
import { usePageOptions, useSyncsWithBook } from "./use-page-options";

type ColoursChoice = PageColours | "original";

const COLOUR_OPTIONS = [
	{ value: "original", label: "Original" },
	{ value: "dark", label: "Dark" },
	{ value: "sepia", label: "Sepia" },
] as const satisfies readonly { value: ColoursChoice; label: string }[];

const GROUP_LABEL = "text-muted-foreground text-xs";

/** The row in More page options that opens these rows; e-ink offers contrast alone. */
export function usePageLookEntry(book: Book) {
	const { isEinkMode } = useTheme();
	const look = usePageLook(book);
	return {
		label: isEinkMode ? "Contrast" : "Page colours",
		summary: pageLookSummary(look, isEinkMode),
		rows: <PageLookRows book={book} />,
	};
}

export function pageLookSummary(look: PageLook, isEink: boolean): string {
	if (isEink) return `${look.contrast}%`;
	const name = COLOUR_OPTIONS.find((o) => o.value === (look.colours ?? "original"))?.label ?? "";
	return look.contrast !== 100 || look.brightness !== 100 ? `${name}, adjusted` : name;
}

/**
 * Page colours, contrast and brightness, kept with the book. A slider shows on
 * the page while it moves and is saved when let go, so a drag is one write.
 */
export function PageLookRows({ book }: { book: Book }) {
	const { change } = usePageOptions(book);
	const { isEinkMode } = useTheme();
	const syncs = useSyncsWithBook();
	const look = usePageLook(book);
	const where = syncs ? "syncs with the book" : "this book";
	useEffect(() => () => previewPageLook(book.id, null), [book.id]);
	// Every saved choice stays in the preview while the rows are open, so a quick
	// second change merges over the first before the book's saved options refresh.
	const save = (patch: LookOptions) => {
		previewPageLook(book.id, patch);
		change({ ...previewOf(book.id) });
	};
	return (
		<>
			{!isEinkMode && (
				<div className="flex flex-col gap-2" data-appearance-row="page-colours">
					<span className={GROUP_LABEL}>Colours · {where}</span>
					<SegmentedControl<ColoursChoice>
						aria-label="Page colours"
						value={look.colours ?? "original"}
						onValueChange={(next) => save({ colours: next === "original" ? undefined : next })}
						options={COLOUR_OPTIONS}
					/>
					<span className={GROUP_LABEL}>Pages that are mostly a picture keep their colours</span>
				</div>
			)}
			<AdjustRow
				row="page-contrast"
				label={`Contrast · ${look.contrast}%${isEinkMode ? `, ${where}` : ""}`}
				icon={<Contrast className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
				name="Contrast"
				range={PAGE_ADJUSTMENTS.contrast}
				value={look.contrast}
				onMove={(contrast) => previewPageLook(book.id, { contrast })}
				onCommit={(contrast) => save({ contrast })}
			/>
			{!isEinkMode && (
				<AdjustRow
					row="page-brightness"
					label={`Page brightness · ${look.brightness}%`}
					icon={<Sun className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
					name="Page brightness"
					range={PAGE_ADJUSTMENTS.brightness}
					value={look.brightness}
					onMove={(brightness) => previewPageLook(book.id, { brightness })}
					onCommit={(brightness) => save({ brightness })}
				/>
			)}
		</>
	);
}

function AdjustRow({
	row,
	label,
	icon,
	name,
	range,
	value,
	onMove,
	onCommit,
}: {
	row: string;
	label: string;
	icon: ReactNode;
	name: string;
	range: { min: number; max: number; step: number };
	value: number;
	onMove: (value: number) => void;
	onCommit: (value: number) => void;
}) {
	return (
		<div className="flex flex-col gap-2" data-appearance-row={row}>
			<span className={`${GROUP_LABEL} tabular-nums`}>{label}</span>
			<div className="flex min-h-11 items-center gap-3">
				{icon}
				<Slider
					min={range.min}
					max={range.max}
					step={range.step}
					value={[value]}
					onValueChange={([next]) => next !== undefined && onMove(next)}
					onValueCommit={([next]) => next !== undefined && onCommit(next)}
					thumbProps={{ "aria-label": name, "aria-valuetext": `${value}%` }}
				/>
			</div>
		</div>
	);
}
