import { DEFAULT_SETTINGS, SETTING_CONSTRAINTS } from "@lesefluss/core";
import { createFileRoute } from "@tanstack/react-router";
import { SlidersHorizontal } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { setSidebarShowsCounts, useSidebarShowsCounts } from "@/components/app-shell/sidebar-prefs";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { ThemeCards } from "@/components/appearance-pickers";
import { PageBody } from "@/components/page-body";
import { ModeCards, READER_MODE_OPTIONS } from "@/components/rsvp-pickers";
import { SettingsRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { StepperRow } from "@/components/settings/stepper-row";
import { useTheme } from "@/contexts/theme-context";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { SIDEBAR_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { queryHooks } from "@/services/db/hooks";
import { SUMMARY_SETTING_HINT } from "@/services/reading-sessions/summary-store";

export const Route = createFileRoute("/tabs/settings/general")({
	component: GeneralSettings,
});

const { APP_FONT_SIZE } = SETTING_CONSTRAINTS;

function GeneralSettings() {
	const { theme, storedTheme, themeMode, isEinkMode, setTheme, setThemeMode } = useTheme();
	const { appFontSize, adjustAppFontSize, setEinkMode } = useAppearanceSettings();
	const { data: settings } = queryHooks.useSettings();
	const { mutate: saveSettings } = queryHooks.useSaveSettings();
	const hasSidebar = useMediaQuery(SIDEBAR_QUERY);
	const showsCounts = useSidebarShowsCounts();

	return (
		<div className="bg-background">
			<PageHeader width="text" title="General" icon={SlidersHorizontal} />
			<PageBody width="text">
				<SettingsSection title="Theme">
					<SettingsRow stacked>
						<ThemeCards
							value={themeMode === "system" ? theme : storedTheme}
							onChange={setTheme}
							disabled={isEinkMode}
						/>
						{isEinkMode && (
							<p className="m-0 mt-3 text-muted-foreground text-xs">
								E-ink display is on and uses its own black-on-white look. Your theme comes back when
								you turn it off.
							</p>
						)}
					</SettingsRow>
					<ToggleRow
						id="theme-follows-system"
						title="System"
						subtitle="Dark or light, as the device is set. Picking a theme above turns this off. On this device only."
						checked={themeMode === "system"}
						disabled={isEinkMode}
						onCheckedChange={(on) => setThemeMode(on ? "system" : "manual")}
					/>
				</SettingsSection>

				<SettingsSection title="Display">
					<StepperRow
						label="App text size"
						hint="Book text size is set under Reader"
						value={appFontSize}
						display={`${appFontSize}px`}
						min={APP_FONT_SIZE.min}
						max={APP_FONT_SIZE.max}
						step={APP_FONT_SIZE.step}
						onChange={(v) => adjustAppFontSize(v - appFontSize)}
					/>
					{hasSidebar && (
						<ToggleRow
							id="sidebar-show-counts"
							title="Show counts in sidebar"
							subtitle="Counts beside smart shelves, collections and series. On this device only."
							checked={showsCounts}
							onCheckedChange={setSidebarShowsCounts}
						/>
					)}
					<ToggleRow
						id="eink-mode"
						title="E-ink display"
						subtitle="For e-readers: no animations, black on white, pages turn instantly. On this device only."
						checked={isEinkMode}
						onCheckedChange={setEinkMode}
					/>
				</SettingsSection>

				<SettingsSection title="Startup">
					<ToggleRow
						id="auto-open-last-book"
						title="Open last book on launch"
						subtitle="Skip the library and continue where you left off."
						checked={settings?.autoOpenLastBook ?? DEFAULT_SETTINGS.AUTO_OPEN_LAST_BOOK}
						onCheckedChange={(v) => saveSettings({ autoOpenLastBook: v })}
					/>
				</SettingsSection>

				<SettingsSection title="After reading">
					<ToggleRow
						id="show-session-summary"
						title="Session summary"
						subtitle={SUMMARY_SETTING_HINT}
						checked={settings?.showSessionSummary ?? DEFAULT_SETTINGS.SHOW_SESSION_SUMMARY}
						onCheckedChange={(v) => saveSettings({ showSessionSummary: v })}
					/>
				</SettingsSection>

				<SettingsSection title="Reading mode" hint="(when opening a book)">
					<SettingsRow stacked>
						<ModeCards
							options={READER_MODE_OPTIONS}
							value={settings?.defaultReaderMode ?? DEFAULT_SETTINGS.DEFAULT_READER_MODE}
							onChange={(mode) => saveSettings({ defaultReaderMode: mode })}
						/>
					</SettingsRow>
				</SettingsSection>
			</PageBody>
		</div>
	);
}
