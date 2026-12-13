import { cn } from "@lesefluss/ui/utils";
import type React from "react";
import type { AppTheme } from "../contexts/theme-context";
import { FONT_FAMILIES } from "../hooks/use-appearance-settings";
import type { ThemeDefinition } from "../theme/registry";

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
	value,
	onChange,
	disabled = false,
	compact = false,
	trailing,
}: {
	themes: readonly ThemeDefinition[];
	/** The chosen theme's id, for the pressed state; a custom theme's presses none of these. */
	value: string;
	onChange: (theme: AppTheme) => void;
	disabled?: boolean;
	/** The reader's Appearance popover: smaller cards, three across in its width. */
	compact?: boolean;
	/** One more cell after the themes, in the same grid (the popover's More themes). */
	trailing?: React.ReactNode;
}) {
	return (
		// One column once a large font scale leaves a card too narrow for its swatch.
		<div className="@container w-full">
			<div
				className={cn(
					"grid @max-[12rem]:grid-cols-1",
					compact ? "grid-cols-3 gap-2" : "@max-[36rem]:grid-cols-3 grid-cols-5 gap-3",
				)}
			>
				{themes.map((t) => (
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
						>
							Aa
						</span>
						<span
							className={cn(
								"max-w-full text-balance break-words @max-[12rem]:text-left text-center font-medium text-foreground",
								compact ? "text-xs leading-tight" : "text-sm",
							)}
						>
							{t.label}
						</span>
					</button>
				))}
				{trailing}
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
	compact = false,
}: {
	value: string;
	onChange: (font: string) => void;
	compact?: boolean;
}) {
	return (
		<div className={cn("grid w-full grid-cols-2", compact ? "gap-2" : "gap-3")}>
			{FONT_FAMILIES.map((f) => (
				<button
					key={f.value}
					type="button"
					onClick={() => onChange(f.value)}
					aria-pressed={value === f.value}
					aria-label={f.name}
					className={cn(
						cardClass(value === f.value, compact),
						"min-w-0 [&:last-child:nth-child(odd)]:col-span-2",
						compact ? "flex-row justify-center gap-2" : "gap-1",
					)}
				>
					<span
						className={cn("font-semibold text-foreground", compact ? "text-base" : "text-2xl")}
						style={{ fontFamily: f.stack }}
					>
						Aa
					</span>
					<span
						className={cn(
							"wrap-anywhere max-w-full font-medium text-foreground",
							compact ? "text-xs" : "text-sm",
						)}
					>
						{f.label}
					</span>
				</button>
			))}
		</div>
	);
}
