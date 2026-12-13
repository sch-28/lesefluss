import type { ThemeSide } from "@lesefluss/core";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { InputHitArea } from "@lesefluss/ui/input";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import { Check, Moon, Palette, RotateCcw, Sun } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import {
	CustomThemeCard,
	customSwatchStyle,
	ImportThemeButton,
	NewThemeCard,
	useCustomThemeActions,
} from "@/components/settings/custom-themes";
import { NavRow, RowLabel, SettingsRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { APPEARANCE_MODE_LABELS, type AppearanceMode, useTheme } from "@/contexts/theme-context";
import type { CustomTheme } from "@/theme/custom-theme";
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

type GalleryFilter = ThemeSide | "custom";

const MODE_HINTS: Record<AppearanceMode, string> = {
	light: "Always the light theme. On this device only.",
	dark: "Always the dark theme. On this device only.",
	system: "System follows the device's light or dark. On this device only.",
	scheduled: "Dark between the set times, light the rest of the day. On this device only.",
};

const FILTER_LABELS: Record<GalleryFilter, string> = {
	light: "Light",
	dark: "Dark",
	custom: "Custom",
};

function AppearanceSettings() {
	const {
		activeSide,
		themeLight,
		themeDark,
		customThemes,
		appearanceMode,
		scheduleFrom,
		scheduleTo,
		isEinkMode,
		setTheme,
		setAppearanceMode,
		setSchedule,
		resetTheme,
	} = useTheme();
	const [filter, setFilter] = useState<GalleryFilter>(activeSide);
	const chosen: Record<ThemeSide, string> = { light: themeLight, dark: themeDark };
	const actions = useCustomThemeActions();
	const customsFor = (side: ThemeSide) => customThemes.filter((t) => t.mode === side);
	const countFor = (f: GalleryFilter) =>
		f === "custom" ? customThemes.length : themesFor(f).length + customsFor(f).length;
	const shownCustoms = filter === "custom" ? customThemes : customsFor(filter);
	const sideCardFor = (side: ThemeSide) => {
		const custom = customThemes.find((t) => t.id === chosen[side]);
		if (custom) return { label: custom.name, style: customSwatchStyle(custom) };
		const theme = themeDefinition(chosen[side] as ThemeId);
		return { label: theme.label, swatch: theme.swatch };
	};
	const renderCustomCard = (theme: CustomTheme) => (
		<CustomThemeCard
			key={theme.id}
			theme={theme}
			isChosen={chosen[theme.mode] === theme.id}
			disabled={isEinkMode}
			onPick={() => setTheme(theme.id)}
			actions={actions}
		/>
	);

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
							onValueChange={setAppearanceMode}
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

				<SettingsSection title="Themes">
					<SettingsRow stacked>
						<div className="grid grid-cols-2 gap-3">
							{(["light", "dark"] as const).map((side) => (
								<SideCard
									key={side}
									side={side}
									{...sideCardFor(side)}
									isNow={!isEinkMode && side === activeSide}
									isShown={side === filter}
									onShow={() => setFilter(side)}
								/>
							))}
						</div>
						<div className="mt-3 flex gap-2">
							{(["light", "dark", "custom"] as const).map((f) => (
								<FilterChip
									key={f}
									selected={f === filter}
									count={countFor(f)}
									onClick={() => setFilter(f)}
									data-testid={`theme-filter-${f}`}
								>
									{FILTER_LABELS[f]}
								</FilterChip>
							))}
						</div>
						<div className="@container mt-3">
							<div className="grid @max-[28rem]:grid-cols-2 grid-cols-3 gap-3">
								{filter !== "custom" &&
									themesFor(filter).map((theme) => (
										<ThemePreviewCard
											key={theme.id}
											theme={theme}
											isChosen={chosen[filter] === theme.id}
											disabled={isEinkMode}
											onPick={() => setTheme(theme.id)}
										/>
									))}
								{shownCustoms.map(renderCustomCard)}
								<NewThemeCard
									onCreate={() => actions.create(filter === "custom" ? activeSide : filter)}
								/>
							</div>
						</div>
						{filter === "custom" && (
							<div className="mt-3 flex flex-col gap-2">
								<ImportThemeButton onFile={(file) => void actions.importFile(file)} />
								<p className="m-0 text-muted-foreground text-xs">
									A theme file someone shared, ending in .lesefluss-theme.json. Importing adds it
									here without applying it.
								</p>
							</div>
						)}
					</SettingsRow>
				</SettingsSection>

				{/* Default colours whatever the theme, so a way back stays readable. */}
				<SettingsSection title="Reset" className="theme-safe bg-background text-foreground">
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

function SideCard({
	side,
	label,
	swatch,
	style,
	isNow,
	isShown,
	onShow,
}: {
	side: ThemeSide;
	label: string;
	/** A built-in theme's swatch classes, or a custom theme's own colours as `style`. */
	swatch?: string;
	style?: React.CSSProperties;
	isNow: boolean;
	isShown: boolean;
	onShow: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onShow}
			aria-pressed={isShown}
			data-testid={`appearance-side-${side}`}
			className={cn(
				"flex min-w-0 flex-col gap-2 rounded-xl border-2 p-3 text-left transition-colors",
				isShown ? "border-primary" : "border-border hover:border-muted-foreground/30",
			)}
		>
			<span className="font-medium text-foreground text-sm">
				When {side}
				{isNow && <span className="font-normal text-muted-foreground"> · now</span>}
			</span>
			<span
				className={cn(
					"flex min-h-9 items-center gap-2 rounded-md border px-2 font-serif text-sm",
					swatch,
				)}
				style={style}
			>
				<span className="min-w-0 flex-1 truncate">{label}</span>
				<span aria-hidden>Aa</span>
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
