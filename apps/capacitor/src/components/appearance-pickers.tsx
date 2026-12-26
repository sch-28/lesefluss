import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import { APPEARANCE_MODE_LABELS, type AppearanceMode } from "../contexts/theme-context";
import { FONT_FAMILIES } from "../hooks/use-appearance-settings";
import { isCustomFontId } from "../theme/custom-fonts";
import type { CustomTheme } from "../theme/custom-theme";
import type { FontFamily } from "../theme/reader-fonts";
import type { ThemeDefinition } from "../theme/registry";
import { AddFontButton, AddFontLabel, RemoveFontButton, RenameFontButton } from "./custom-fonts";
import { customSwatchStyle } from "./settings/custom-themes";

/** Light, Dark and System; Scheduled only while it is the mode, as Appearance alone sets its times. */
export function ModeSwitch({
	value,
	onChange,
	disabled,
	className,
}: {
	value: AppearanceMode;
	onChange: (mode: AppearanceMode) => void;
	disabled?: boolean;
	className?: string;
}) {
	const modes: AppearanceMode[] =
		value === "scheduled" ? ["light", "dark", "system", "scheduled"] : ["light", "dark", "system"];
	return (
		<SegmentedControl<AppearanceMode>
			aria-label="Mode"
			data-testid="mode-switch"
			value={value}
			onValueChange={onChange}
			options={modes.map((m) => ({ value: m, label: APPEARANCE_MODE_LABELS[m] }))}
			disabled={disabled}
			// Wraps rather than spills when large text makes a label wider than its third of the row.
			className={cn("flex-wrap", className)}
			itemClassName="min-w-fit px-2"
		/>
	);
}

/** Two lines tall in every cell, so a grid keeps its height whichever names it shows. */
export const COMPACT_LABEL = "line-clamp-2 min-h-[2lh] text-xs leading-tight";

const cardClass = (isActive: boolean, compact = false) =>
	cn(
		"flex flex-col items-center rounded-lg border-2 transition-colors",
		compact ? "p-1.5" : "p-3",
		isActive
			? "border-primary bg-primary/5"
			: "border-border bg-card hover:border-muted-foreground/30",
	);

export function ThemeCards({
	themes,
	customs = [],
	value,
	onChange,
	disabled = false,
	compact = false,
	trailing,
	minCells = 0,
}: {
	themes: readonly ThemeDefinition[];
	/** The side's custom themes, after the built-in ones. */
	customs?: readonly CustomTheme[];
	/** The chosen theme's id, built-in or custom, for the pressed state. */
	value: string;
	onChange: (id: string) => void;
	disabled?: boolean;
	/** The reader's Appearance popover: smaller cards, three across in its width. */
	compact?: boolean;
	/** One more cell after the themes, in the same grid (the popover's More themes). */
	trailing?: React.ReactNode;
	/** Empty cells pad the grid to this many, so switching sides keeps its height. */
	minCells?: number;
}) {
	const cards = [
		...themes.map((t) => ({ id: t.id, label: t.label, swatch: t.swatch, style: undefined })),
		...customs.map((t) => ({ id: t.id, label: t.name, swatch: "", style: customSwatchStyle(t) })),
	];
	const padding = Math.max(0, minCells - cards.length - (trailing ? 1 : 0));
	return (
		// One column once a large font scale leaves a card too narrow for its swatch.
		<div className="@container w-full">
			<div
				className={cn(
					"grid @max-[12rem]:grid-cols-1",
					compact ? "grid-cols-3 gap-2" : "@max-[36rem]:grid-cols-3 grid-cols-5 gap-3",
				)}
			>
				{cards.map((t) => (
					<button
						key={t.id}
						type="button"
						onClick={() => onChange(t.id)}
						aria-pressed={value === t.id}
						aria-label={t.label}
						disabled={disabled}
						className={cn(
							cardClass(value === t.id, compact),
							compact ? "min-w-0 gap-1" : "min-w-0 gap-2",
							// One column: a row per theme, swatch beside its name, so the
							// list does not run several screens long.
							"@max-[12rem]:flex-row @max-[12rem]:gap-3 @max-[12rem]:py-2",
							disabled && "opacity-50",
						)}
					>
						<span
							className={cn(
								"flex items-center justify-center rounded-md border font-semibold",
								compact ? "size-8 text-sm" : "size-12 text-xl",
								t.swatch,
							)}
							style={t.style}
						>
							Aa
						</span>
						<span
							className={cn(
								"max-w-full text-balance break-words @max-[12rem]:text-left text-center font-medium text-foreground",
								compact ? COMPACT_LABEL : "text-sm",
							)}
						>
							{t.label}
						</span>
					</button>
				))}
				{trailing}
				{Array.from({ length: padding }, (_, i) => (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: identical empty cells
						key={i}
						aria-hidden
						className={cn(
							cardClass(false, compact),
							"invisible min-w-0",
							compact ? "gap-1" : "gap-2",
						)}
					>
						<span className={compact ? "size-8" : "size-12"} />
						<span className={compact ? COMPACT_LABEL : "text-sm"}>&nbsp;</span>
					</span>
				))}
			</div>
		</div>
	);
}

/** A cell shaped like a theme card, for an action beside the themes. */
export function themeCardActionClass(compact = false) {
	return cn(cardClass(false, compact), compact ? "min-w-0 gap-1" : "min-w-0 gap-2");
}

export function FontCards({
	value,
	onChange,
	fonts = FONT_FAMILIES,
	canAdd = false,
	canRemove = false,
	compact = false,
}: {
	value: string;
	onChange: (font: string) => void;
	fonts?: readonly FontFamily[];
	/** Ends the grid with an Add font card. */
	canAdd?: boolean;
	/** Gives each added font's card a remove button. */
	canRemove?: boolean;
	compact?: boolean;
}) {
	return (
		<div className="@container w-full">
			<div className={cn("grid @max-[16rem]:grid-cols-1 grid-cols-2", compact ? "gap-2" : "gap-3")}>
				{fonts.map((f) => {
					const isRemovable = canRemove && isCustomFontId(f.value);
					return (
						<div key={f.value} className="relative flex min-w-0">
							<button
								type="button"
								onClick={() => onChange(f.value)}
								aria-pressed={value === f.value}
								aria-label={f.name}
								className={cn(
									cardClass(value === f.value, compact),
									"min-w-0 flex-1",
									compact ? "flex-row justify-center gap-2" : "gap-1",
									// The rename and remove buttons' own slot, so it never covers the sample at large text.
									isRemovable && "pt-11",
								)}
							>
								<span
									className={cn(
										"font-semibold text-foreground",
										compact ? "text-base" : "text-2xl",
									)}
									style={{ fontFamily: f.stack }}
								>
									Aa
								</span>
								<span
									className={cn(
										"max-w-full hyphens-auto break-words text-center font-medium text-foreground",
										compact ? "text-xs" : "text-sm",
									)}
								>
									{f.label}
								</span>
							</button>
							{isRemovable && (
								<>
									<RenameFontButton font={f} className="absolute top-1 left-1" />
									<RemoveFontButton font={f} />
								</>
							)}
						</div>
					);
				})}
				{canAdd && (
					<AddFontButton
						className={cn(
							cardClass(false, compact),
							"min-w-0 border-dashed text-muted-foreground",
							compact ? "flex-row justify-center gap-2" : "gap-1",
						)}
					>
						<AddFontLabel compact={compact} />
					</AddFontButton>
				)}
			</div>
		</div>
	);
}
