import type { ThemeSide } from "@lesefluss/core";
import { InputHitArea } from "@lesefluss/ui/input";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import { Check, Moon, Palette, RotateCcw, Sun } from "lucide-react";
import type React from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import {
	CustomThemeCard,
	customSwatchStyle,
	ImportThemeRow,
	NewThemeCard,
	useCustomThemeActions,
} from "@/components/settings/custom-themes";
import { NavRow, RowLabel, SettingsRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { APPEARANCE_MODE_LABELS, type AppearanceMode, useTheme } from "@/contexts/theme-context";
import { type CustomTheme, isHardToRead } from "@/theme/custom-theme";
import {
	DEFAULT_THEME_BY_MODE,
	type ThemeDefinition,
	type ThemeId,
	themeDefinition,
	themesFor,
} from "@/theme/registry";

export const Route = createFileRoute("/tabs/settings/appearance")({
	component: AppearanceSettings,
});

const MODE_OPTIONS = (["light", "dark", "system", "scheduled"] as const).map((value) => ({
	value,
	label: APPEARANCE_MODE_LABELS[value],
}));

const MODE_HINTS: Record<AppearanceMode, string> = {
	light: "Always the light theme. On this device only.",
	dark: "Always the dark theme. On this device only.",
	system: "System follows the device's light or dark. On this device only.",
	scheduled: "Dark between the set times, light the rest of the day. On this device only.",
};

const SIDE_LABELS: Record<ThemeSide, string> = { light: "Light", dark: "Dark" };

/** When a side's theme shows, in the words of the Mode control above it. */
function whenSideShows(side: ThemeSide, mode: AppearanceMode, from: string, to: string): string {
	if (mode === "system") return `Shows when the device is set to ${side}.`;
	if (mode === "scheduled")
		return side === "dark" ? `Shows from ${from} to ${to}.` : `Shows from ${to} to ${from}.`;
	return `Shows when Mode is ${SIDE_LABELS[side]}.`;
}

function AppearanceSettings() {
	const {
		activeSide,
		themeLight,
		themeDark,
		customThemes,
		systemThemes,
		customTheme,
		appearanceMode,
		scheduleFrom,
		scheduleTo,
		isEinkMode,
		setTheme,
		setAppearanceMode,
		setSchedule,
		resetTheme,
	} = useTheme();
	const chosen: Record<ThemeSide, string> = { light: themeLight, dark: themeDark };
	const whenShows = (side: ThemeSide) =>
		whenSideShows(side, appearanceMode, scheduleFrom, scheduleTo);
	const isShowing = (side: ThemeSide) => !isEinkMode && side === activeSide;

	/** A pick on the side not showing changes nothing on screen, so it says what it did. */
	const pick = (id: string, side: ThemeSide, message: string | null, added?: CustomTheme) => {
		setTheme(id, added);
		if (isShowing(side) || isEinkMode) {
			if (message) toast.success(message, { id: "theme-picked" });
			return;
		}
		toast.success(`${message ?? ""} ${whenShows(side)}`.trim(), {
			id: "theme-picked",
			action: {
				label: `Switch to ${SIDE_LABELS[side]}`,
				onClick: () => setAppearanceMode(side),
			},
		});
	};
	const actions = useCustomThemeActions((theme) =>
		pick(
			theme.id,
			theme.mode,
			isShowing(theme.mode)
				? `Added "${theme.name}"`
				: `Added "${theme.name}" as your ${theme.mode} theme.`,
			theme,
		),
	);
	const labelOf = (id: string) =>
		[...systemThemes, ...customThemes].find((t) => t.id === id)?.name ??
		themeDefinition(id as ThemeId).label;
	const pickedMessage = (id: string, side: ThemeSide) =>
		isShowing(side) ? null : `${SIDE_LABELS[side]} theme: ${labelOf(id)}.`;
	// A theme too faint to read would hide the way back to the defaults.
	const isThemeHardToRead = !!customTheme && isHardToRead(customTheme.colors);

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Appearance" icon={Palette} />
			<PageBody width="text">
				<SettingsSection title="Mode">
					<SettingsRow stacked>
						<SegmentedControl<AppearanceMode>
							aria-label="Mode"
							data-testid="appearance-mode"
							value={appearanceMode}
							onValueChange={(mode) => {
								toast.dismiss("theme-picked");
								setAppearanceMode(mode);
							}}
							options={MODE_OPTIONS}
							disabled={isEinkMode}
						/>
						<p className="m-0 mt-2 text-muted-foreground text-xs">
							{isEinkMode
								? "E-ink display is on and uses its own black-on-white look. Your themes come back when you turn it off."
								: MODE_HINTS[appearanceMode]}
						</p>
					</SettingsRow>
					{appearanceMode === "scheduled" && !isEinkMode && (
						<>
							<ScheduleTimeRow
								icon={Moon}
								label="Dark from"
								value={scheduleFrom}
								onChange={(from) => setSchedule({ from })}
								testId="theme-schedule-from"
							/>
							<ScheduleTimeRow
								icon={Sun}
								label="Light from"
								value={scheduleTo}
								onChange={(to) => setSchedule({ to })}
								testId="theme-schedule-to"
							/>
						</>
					)}
				</SettingsSection>

				{(["light", "dark"] as const).map((side) => (
					<div key={side} data-testid={`appearance-side-${side}`}>
						<SettingsSection
							title={`${SIDE_LABELS[side]} theme`}
							hint={`${whenShows(side)}${isShowing(side) ? " Showing now." : ""}`}
						>
							<SettingsRow stacked>
								<div className="@container">
									<div className="grid @max-[28rem]:grid-cols-2 grid-cols-3 gap-3">
										{themesFor(side).map((theme) => (
											<ThemePreviewCard
												key={theme.id}
												theme={theme}
												isChosen={chosen[side] === theme.id}
												disabled={isEinkMode}
												onPick={() => pick(theme.id, side, pickedMessage(theme.id, side))}
											/>
										))}
										{systemThemes
											.filter((t) => t.mode === side)
											.map((theme) => (
												<SystemThemeCard
													key={theme.id}
													theme={theme}
													isChosen={chosen[side] === theme.id}
													disabled={isEinkMode}
													onPick={() => pick(theme.id, side, pickedMessage(theme.id, side))}
												/>
											))}
										{customThemes
											.filter((t) => t.mode === side)
											.map((theme) => (
												<CustomThemeCard
													key={theme.id}
													theme={theme}
													isChosen={chosen[side] === theme.id}
													disabled={isEinkMode}
													onPick={() => pick(theme.id, side, pickedMessage(theme.id, side))}
													actions={actions}
												/>
											))}
										<NewThemeCard side={side} onCreate={() => actions.create(side)} />
									</div>
								</div>
							</SettingsRow>
						</SettingsSection>
					</div>
				))}

				<SettingsSection
					title="More"
					className={isThemeHardToRead ? "theme-safe bg-background text-foreground" : undefined}
				>
					<ImportThemeRow onFile={(file) => void actions.importFile(file)} />
					<NavRow
						icon={RotateCcw}
						title="Reset theme to default"
						subtitle="System mode, default light and dark themes. Custom themes stay."
						onClick={resetTheme}
						inPlace
					/>
				</SettingsSection>
			</PageBody>
			{actions.editorElement}
		</div>
	);
}

function ScheduleTimeRow({
	icon: Icon,
	label,
	value,
	onChange,
	testId,
}: {
	icon: React.ComponentType<{ className?: string }>;
	label: string;
	value: string;
	onChange: (time: string) => void;
	testId: string;
}) {
	return (
		<SettingsRow>
			<Icon className="size-5 text-muted-foreground" />
			<RowLabel title={label} />
			<InputHitArea className="ml-auto">
				<input
					type="time"
					aria-label={label}
					data-testid={testId}
					value={value}
					onChange={(e) => {
						if (e.target.value) onChange(e.target.value);
					}}
					className="min-h-9 rounded-md border border-input bg-background px-2 text-foreground tabular-nums"
				/>
			</InputHitArea>
		</SettingsRow>
	);
}

/** Material You: the device's own colours, so no menu to edit or delete it. */
function SystemThemeCard({
	theme,
	isChosen,
	disabled,
	onPick,
}: {
	theme: CustomTheme;
	isChosen: boolean;
	disabled: boolean;
	onPick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onPick}
			disabled={disabled}
			aria-pressed={isChosen}
			aria-label={`${theme.name}, ${theme.mode} theme, colours from your device`}
			data-theme-card={theme.id}
			className={cn(
				"flex min-w-0 flex-col overflow-hidden rounded-xl border-2 text-left transition-colors",
				isChosen ? "border-primary" : "border-border hover:border-muted-foreground/30",
				disabled && "opacity-50",
			)}
		>
			<span
				className="flex h-20 flex-col gap-2 p-3 font-serif text-xs"
				style={customSwatchStyle(theme)}
			>
				<span className="h-2.5 rounded-sm" style={{ backgroundColor: theme.colors.accent }} />
				<span className="line-clamp-2">Call me Ishmael. Some years ago…</span>
			</span>
			<span className="flex min-h-12 flex-col justify-center bg-card px-3 py-2 text-sm">
				<span className="flex min-w-0 items-center gap-2">
					<span className="min-w-0 flex-1 truncate font-medium text-foreground">{theme.name}</span>
					{isChosen && <Check className="size-4 shrink-0 text-primary" />}
				</span>
				<span className="text-muted-foreground text-xs">From your wallpaper</span>
			</span>
		</button>
	);
}

function ThemePreviewCard({
	theme,
	isChosen,
	disabled,
	onPick,
}: {
	theme: ThemeDefinition;
	isChosen: boolean;
	disabled: boolean;
	onPick: () => void;
}) {
	const isDefault = DEFAULT_THEME_BY_MODE[theme.mode] === theme.id;
	return (
		<button
			type="button"
			onClick={onPick}
			disabled={disabled}
			aria-pressed={isChosen}
			aria-label={`${theme.label}, ${theme.mode} theme`}
			data-theme-card={theme.id}
			className={cn(
				"flex min-w-0 flex-col overflow-hidden rounded-xl border-2 text-left transition-colors",
				isChosen ? "border-primary" : "border-border hover:border-muted-foreground/30",
				disabled && "opacity-50",
			)}
		>
			<span
				className={cn("flex h-20 flex-col gap-2 border-0 p-3 font-serif text-xs", theme.swatch)}
			>
				<span className="h-2.5 rounded-sm bg-current/15" />
				<span className="line-clamp-2">Call me Ishmael. Some years ago…</span>
			</span>
			<span className="flex items-center gap-2 bg-card px-3 py-2 text-sm">
				<span className="min-w-0 flex-1 truncate font-medium text-foreground">{theme.label}</span>
				{isChosen ? (
					<Check className="size-4 shrink-0 text-primary" />
				) : (
					isDefault && <span className="shrink-0 text-muted-foreground text-xs">default</span>
				)}
			</span>
		</button>
	);
}
