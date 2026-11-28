import type { PaginationStyle, ReaderColumns, ReaderTextWidth } from "@lesefluss/core";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";

export const COLUMN_OPTIONS: { value: ReaderColumns; label: string }[] = [
	{ value: "auto", label: "Auto" },
	{ value: "1", label: "1" },
	{ value: "2", label: "2" },
	{ value: "3", label: "3" },
];

export const TEXT_WIDTH_OPTIONS: { value: ReaderTextWidth; label: string }[] = [
	{ value: "narrow", label: "Narrow" },
	{ value: "medium", label: "Medium" },
	{ value: "wide", label: "Wide" },
	{ value: "full", label: "Full" },
];

/** Large system text wraps the items onto a second row instead of spilling out of them. */
export const WRAPPING_SEGMENTS = { className: "flex-wrap", itemClassName: "min-w-fit" };

export const SCROLL_COLUMNS_NOTE = "Columns are for the page layout";

const labelOf = <T extends string>(options: { value: T; label: string }[], value: T) =>
	options.find((o) => o.value === value)?.label ?? value;

/** The Aa menu's Layout row: "Page, Auto columns, Medium"; scroll has no columns to name. */
export function layoutSummary(
	layout: PaginationStyle,
	columns: ReaderColumns,
	textWidth: ReaderTextWidth,
): string {
	const width = labelOf(TEXT_WIDTH_OPTIONS, textWidth);
	if (layout === "scroll") return `Scroll, ${width}`;
	const count =
		columns === "auto" ? "Auto columns" : columns === "1" ? "1 column" : `${columns} columns`;
	return `Page, ${count}, ${width}`;
}

export function ColumnsControl({
	value,
	onChange,
	disabled,
}: {
	value: ReaderColumns;
	onChange: (v: ReaderColumns) => void;
	disabled?: boolean;
}) {
	return (
		<SegmentedControl
			aria-label="Columns"
			value={value}
			onValueChange={onChange}
			options={COLUMN_OPTIONS}
			disabled={disabled}
			{...WRAPPING_SEGMENTS}
		/>
	);
}

export function TextWidthControl({
	value,
	onChange,
}: {
	value: ReaderTextWidth;
	onChange: (v: ReaderTextWidth) => void;
}) {
	return (
		<SegmentedControl
			aria-label="Text width"
			value={value}
			onValueChange={onChange}
			options={TEXT_WIDTH_OPTIONS}
			{...WRAPPING_SEGMENTS}
		/>
	);
}
