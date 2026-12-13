import type { ThemeSide } from "@lesefluss/core";
import { FilterChip } from "@lesefluss/ui/filter-chip";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import { Check, Palette } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { PageBody } from "@/components/page-body";
import { SettingsRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import {
	APPEARANCE_MODE_LABELS,
	type AppearanceMode,
	type AppTheme,
	useTheme,
} from "@/contexts/theme-context";
import {
	DEFAULT_THEME_BY_MODE,
	type ThemeDefinition,
	themeDefinition,
	themesFor,
} from "@/theme/registry";

export const Route = createFileRoute("/tabs/settings/appearance")({
	component: AppearanceSettings,
});

const MODE_OPTIONS = (["light", "dark", "system"] as const).map((value) => ({
	value,
	label: APPEARANCE_MODE_LABELS[value],
}));

const SIDE_LABELS: Record<ThemeSide, string> = { light: "Light", dark: "Dark" };

function AppearanceSettings() {
	const {
		activeSide,
		themeLight,
		themeDark,
		appearanceMode,
		isEinkMode,
		setTheme,
		setAppearanceMode,
	} = useTheme();
	const [shownSide, setShownSide] = useState<ThemeSide>(activeSide);
	const chosen: Record<ThemeSide, AppTheme> = { light: themeLight, dark: themeDark };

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
								: "System follows the device's light or dark. On this device only."}
						</p>
					</SettingsRow>
				</SettingsSection>

				<SettingsSection title="Themes">
					<SettingsRow stacked>
						<div className="grid grid-cols-2 gap-3">
							{(["light", "dark"] as const).map((side) => (
								<SideCard
									key={side}
									side={side}
									theme={themeDefinition(chosen[side])}
									isNow={!isEinkMode && side === activeSide}
									isShown={side === shownSide}
									onShow={() => setShownSide(side)}
								/>
							))}
						</div>
						<div className="mt-3 flex gap-2">
							{(["light", "dark"] as const).map((side) => (
								<FilterChip
									key={side}
									selected={side === shownSide}
									count={themesFor(side).length}
									onClick={() => setShownSide(side)}
								>
									{SIDE_LABELS[side]}
								</FilterChip>
							))}
						</div>
						<div className="@container mt-3">
							<div className="grid @max-[28rem]:grid-cols-2 grid-cols-3 gap-3">
								{themesFor(shownSide).map((theme) => (
									<ThemePreviewCard
										key={theme.id}
										theme={theme}
										isChosen={chosen[shownSide] === theme.id}
										disabled={isEinkMode}
										onPick={() => setTheme(theme.id)}
									/>
								))}
							</div>
						</div>
					</SettingsRow>
				</SettingsSection>
			</PageBody>
		</div>
	);
}

function SideCard({
	side,
	theme,
	isNow,
	isShown,
	onShow,
}: {
	side: ThemeSide;
	theme: ThemeDefinition;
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
					theme.swatch,
				)}
			>
				<span className="min-w-0 flex-1 truncate">{theme.label}</span>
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
