import { Capacitor } from "@capacitor/core";
import { ambienceLayers, DEFAULT_SETTINGS, type SpeedWindow } from "@lesefluss/core";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
	AudioWaveform,
	Bell,
	BookA,
	BookOpen,
	Cloud,
	CloudCheck,
	Cog,
	Cpu,
	Download,
	Gauge,
	Globe,
	HardDrive,
	Headphones,
	Loader2,
	Megaphone,
	MessageCircle,
	Monitor,
	Palette,
	Scale,
	ShieldCheck,
	SlidersHorizontal,
	Sparkles,
	SquarePlus,
	Target,
	TextSearch,
	Users,
	Zap,
} from "lucide-react";
import { useEffect, useState } from "react";
import { mixLabel } from "@/components/ambience/sounds";
import { TabHeader } from "@/components/app-shell/tab-header";
import BLEIndicator from "@/components/ble-indicator";
import { PageBody } from "@/components/page-body";
import { AppVersionLine } from "@/components/settings/app-version";
import { NavRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { OnTheWebCard } from "@/components/web-limitations";
import { SHOW_WHATS_NEW_EVENT } from "@/components/whats-new-modal";
import { useBLE } from "@/contexts/ble-context";
import { useSyncContext } from "@/contexts/sync-context";
import { APPEARANCE_MODE_LABELS, useTheme } from "@/contexts/theme-context";
import { useAppearanceSettings } from "@/hooks/use-appearance-settings";
import { useSavedAmbience } from "@/services/ambience/use-ambience";
import { BLEConnectionState } from "@/services/ble";
import { queryHooks } from "@/services/db/hooks";
import { lookupSummary } from "@/services/dictionaries/order";
import { areRemindersSupported } from "@/services/goal-reminders";
import { isPushSupported } from "@/services/push";
import { SYNC_ENABLED } from "@/services/sync";
import {
	type DeviceDiagnostics,
	getDeviceDiagnostics,
	isTelemetryEnabled,
} from "@/services/telemetry";
import { IS_READ_ALOUD_SUPPORTED } from "@/services/tts";
import { READ_ALOUD_MISSING_NOTE, useIsReadAloudMissing } from "@/services/tts/availability";
import { isHardToRead } from "@/theme/custom-theme";
import { openLink } from "@/utils/open-link";
import { IS_BROWSER, IS_DESKTOP, IS_WEB, installGuideKind } from "@/utils/platform";

export const Route = createFileRoute("/tabs/settings/")({
	component: SettingsLanding,
});

const SPEED_SUBTITLES: Record<SpeedWindow, string> = {
	recent: "Speed from your last 10h",
	"30d": "Speed from the last 30 days",
	all: "Speed from all your reading",
};

function SettingsLanding() {
	const navigate = useNavigate();
	const { data: settings, isPending } = queryHooks.useSettings();
	const dictionariesSubtitle = lookupSummary(
		queryHooks.useLookupSources(),
		settings?.wikipediaEnabled ?? true,
	);
	const isReadAloudMissing = useIsReadAloudMissing();
	const { connectionState, connectedDevice } = useBLE();
	const { themeLabel, appearanceMode, isEinkMode, customTheme } = useTheme();
	const isThemeHardToRead = !!customTheme && isHardToRead(customTheme.colors);
	const { isLoggedIn, userEmail } = useSyncContext();
	const [diagnostics, setDiagnostics] = useState<DeviceDiagnostics | null>(null);

	useEffect(() => {
		getDeviceDiagnostics()
			.then(setDiagnostics)
			.catch(() => {});
	}, []);

	const { paginationStyle, font } = useAppearanceSettings();

	const isConnected = connectionState === BLEConnectionState.CONNECTED;
	const isTransitioning =
		connectionState === BLEConnectionState.CONNECTING ||
		connectionState === BLEConnectionState.DISCONNECTING;

	const rsvpSubtitle = settings
		? `${settings.wpm} wpm · Comma ${settings.delayComma.toFixed(1)}× · Period ${settings.delayPeriod.toFixed(1)}×`
		: "Loading...";
	const appearanceSubtitle = isEinkMode
		? "E-ink display"
		: `${APPEARANCE_MODE_LABELS[appearanceMode]} mode · ${/\btheme$/i.test(themeLabel) ? themeLabel : `${themeLabel} theme`}`;
	const readerSubtitle = settings
		? `${font.label} · ${settings.readerFontSize}px · ${paginationStyle === "page" ? "Page" : "Scroll"}`
		: "Loading...";
	const deviceSubtitle = isConnected
		? connectedDevice?.name || "Connected"
		: isTransitioning
			? "Connecting..."
			: "No device";
	const { isRunning: isAmbienceRunning, mix } = useSavedAmbience();
	const ambienceMixLabel = mixLabel(ambienceLayers(mix));
	const ambienceSubtitle =
		ambienceMixLabel && !isAmbienceRunning ? "Stopped" : ambienceMixLabel || "No sounds chosen";
	const syncSubtitle = isLoggedIn ? (userEmail ?? "Connected") : "Not signed in";

	const showWhatsNew = () => window.dispatchEvent(new Event(SHOW_WHATS_NEW_EVENT));
	const openFeedback = () => {
		const params = new URLSearchParams({
			source: IS_DESKTOP ? "desktop-app" : IS_WEB ? "web-app" : "app",
			// The feedback form knows web, extension and android; the desktop app is closest to web.
			platform: Capacitor.getPlatform(),
			account: isLoggedIn ? "signed" : "none",
		});
		if (diagnostics?.version) params.set("v", diagnostics.version);
		if (diagnostics?.os) params.set("os", diagnostics.os);
		if (diagnostics?.webview) params.set("wv", diagnostics.webview);
		const base = IS_BROWSER ? "/feedback" : "https://lesefluss.app/feedback";
		openLink(`${base}?${params.toString()}`, { nativeTarget: "system" });
	};
	const openWebsite = () => openLink("https://lesefluss.app", { nativeTarget: "system" });
	const replayOnboarding = () => navigate({ to: "/onboarding" });

	const showDevicesAndSync = !IS_WEB || SYNC_ENABLED;

	if (isPending) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-background">
				<Loader2 className="size-8 animate-spin text-muted-foreground" />
			</div>
		);
	}

	return (
		<div className="bg-background">
			<TabHeader width="text" title="Settings" icon={Cog} right={!IS_WEB && <BLEIndicator />} />
			<PageBody width="text">
				<SettingsSection title="Reading">
					<NavRow
						icon={BookOpen}
						title="Reader"
						subtitle={readerSubtitle}
						to="/tabs/settings/reader"
					/>
					<NavRow icon={Zap} title="RSVP" subtitle={rsvpSubtitle} to="/tabs/settings/rsvp" />
					<NavRow
						icon={Target}
						title="Goals"
						subtitle={areRemindersSupported() ? "Daily goals · Reminders" : "Daily goals"}
						to="/tabs/settings/goals"
					/>
					{IS_READ_ALOUD_SUPPORTED && (
						<NavRow
							icon={Headphones}
							title="Listen"
							subtitle={
								isReadAloudMissing
									? READ_ALOUD_MISSING_NOTE
									: `${settings?.ttsWpm ?? DEFAULT_SETTINGS.TTS_WPM} wpm · Voices`
							}
							to="/tabs/settings/read-aloud"
						/>
					)}
					<NavRow
						icon={AudioWaveform}
						title="Ambient sound"
						subtitle={ambienceSubtitle}
						to="/tabs/settings/ambient-sound"
					/>
					<NavRow
						icon={Gauge}
						title="Speed & estimates"
						subtitle={SPEED_SUBTITLES[settings?.speedWindow ?? DEFAULT_SETTINGS.SPEED_WINDOW]}
						to="/tabs/settings/speed"
					/>
					<NavRow
						icon={BookA}
						title="Dictionaries"
						subtitle={dictionariesSubtitle}
						to="/tabs/settings/dictionaries"
					/>
				</SettingsSection>

				<SettingsSection title="Data">
					<NavRow
						icon={Download}
						title="Backup & export"
						subtitle="Backup · Restore · Highlights"
						to="/tabs/settings/export"
					/>
					<NavRow
						icon={TextSearch}
						title="Search"
						subtitle="Search inside book text"
						to="/tabs/settings/search"
					/>
				</SettingsSection>

				<SettingsSection title="App">
					{/* A theme too faint to read would hide the way to Reset. */}
					<div
						className={isThemeHardToRead ? "theme-safe bg-background text-foreground" : undefined}
					>
						<NavRow
							icon={Palette}
							title="Appearance"
							subtitle={appearanceSubtitle}
							to="/tabs/settings/appearance"
						/>
					</div>
					<NavRow
						icon={SlidersHorizontal}
						title="General"
						subtitle="App text · Startup · Reading mode"
						to="/tabs/settings/general"
					/>
					{IS_DESKTOP && (
						<NavRow
							icon={Monitor}
							title="Desktop"
							subtitle="Tray · Shortcut · Start on login"
							to="/tabs/settings/desktop"
						/>
					)}
					{installGuideKind() && (
						<NavRow
							icon={SquarePlus}
							title="Add to Home Screen"
							subtitle="Full screen, offline, your library kept safe"
							to="/install"
						/>
					)}
				</SettingsSection>

				{showDevicesAndSync && (
					<SettingsSection title="Devices & sync">
						{!IS_WEB && (
							<NavRow
								icon={Cpu}
								title="Device"
								subtitle={deviceSubtitle}
								to="/tabs/settings/device"
							/>
						)}
						{SYNC_ENABLED && (
							<NavRow
								icon={isLoggedIn ? CloudCheck : Cloud}
								iconClassName="size-5 text-muted-foreground"
								title="Lesefluss cloud"
								subtitle={syncSubtitle}
								to="/tabs/settings/sync"
							/>
						)}
						<NavRow
							icon={HardDrive}
							title="Your storage"
							subtitle={
								settings?.useOwnStorage
									? "S3 and OPDS connections"
									: "Your S3 bucket or OPDS server"
							}
							to="/tabs/settings/storage"
						/>
					</SettingsSection>
				)}

				{SYNC_ENABLED && (
					<SettingsSection title="Social">
						<NavRow
							icon={Users}
							title="Social profile"
							subtitle={
								isLoggedIn ? "Handle, avatar and who sees what" : "Sign in to read with friends"
							}
							to="/tabs/settings/social"
						/>
						{isPushSupported() && (
							<NavRow
								icon={Bell}
								title="Notifications"
								subtitle="What friends can notify you about"
								to="/tabs/settings/notifications"
							/>
						)}
					</SettingsSection>
				)}

				<SettingsSection title="Privacy">
					{IS_BROWSER ? (
						<NavRow
							icon={ShieldCheck}
							title="Diagnostics"
							subtitle="Nothing is sent from the web app"
							to="/tabs/settings/diagnostics"
						/>
					) : (
						<NavRow
							icon={ShieldCheck}
							title="Anonymous diagnostics"
							subtitle={isTelemetryEnabled() ? "On" : "Off"}
							to="/tabs/settings/diagnostics"
						/>
					)}
				</SettingsSection>

				<SettingsSection title="About">
					{!IS_WEB && (
						<NavRow icon={Globe} title="Website" subtitle="lesefluss.app" onClick={openWebsite} />
					)}
					<NavRow
						icon={Megaphone}
						title="What's new"
						subtitle="See recent updates"
						onClick={showWhatsNew}
					/>
					<NavRow
						icon={MessageCircle}
						title="Send feedback"
						subtitle="Ideas, bugs, or rough edges"
						onClick={openFeedback}
					/>
					<NavRow
						icon={Sparkles}
						title="Show onboarding"
						subtitle="Walk through the intro again"
						onClick={replayOnboarding}
					/>
					<NavRow
						icon={Scale}
						title="Open source licenses"
						subtitle="Fonts, sounds, piano recordings and code"
						to="/tabs/settings/licenses"
					/>
					<AppVersionLine />
				</SettingsSection>

				{IS_BROWSER && <OnTheWebCard />}
			</PageBody>
		</div>
	);
}
