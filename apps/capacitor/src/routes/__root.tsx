import { SplashScreen } from "@capacitor/splash-screen";
import { createRootRoute, Outlet, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useCommandDispatcher } from "@/commands/dispatcher";
import { useGlobalCommands } from "@/commands/global";
import { AppShell } from "@/components/app-shell/AppShell";
import { DesktopShellSync } from "@/components/app-shell/desktop-shell-sync";
import { HardwareBack } from "@/components/app-shell/hardware-back";
import { TitleBar } from "@/components/app-shell/title-bar";
import { useIsFullScreen } from "@/components/app-shell/use-is-full-screen";
import CommandPalette from "@/components/command-palette";
import { PushOfferDialog } from "@/components/push/push-offer-dialog";
import { SessionSummarySheet } from "@/components/session-summary/session-summary-sheet";
import ShareIntentHandler from "@/components/share-intent-handler";
import ShortcutSheet from "@/components/shortcut-sheet";
import { Toaster } from "@/components/toast";
import WhatsNewModal from "@/components/whats-new-modal";
import { FileDropProvider } from "@/contexts/file-drop-context";
import { ImportStagingProvider } from "@/contexts/import-staging-context";
import { isDarkTheme, useTheme } from "@/contexts/theme-context";
import { MiniHost } from "@/pages/mini/mini-host";
import { useDeepLinks } from "@/services/deep-links/use-deep-links";
import { useEinkSuggestion } from "@/services/eink-suggestion/use-eink-suggestion";
import { useGoalReminders } from "@/services/goal-reminders/use-goal-reminders";
import { usePushNotifications } from "@/services/push/use-push-notifications";
import { clearRetiredReaderKeys } from "@/services/retired-reader-keys";
import { checkForUpdate } from "@/services/update-check";
import { IS_DESKTOP } from "@/utils/platform";

export const Route = createRootRoute({
	component: RootLayout,
});

function RootLayout() {
	const isFullScreen = useIsFullScreen();
	const { theme } = useTheme();
	const router = useRouter();
	useDeepLinks();
	usePushNotifications();
	useGoalReminders();
	useEinkSuggestion();
	// Here, not in AppShell: the reader renders without it and must not get a second listener.
	useCommandDispatcher();
	useGlobalCommands();

	useEffect(() => {
		SplashScreen.hide().catch(() => {});
		void checkForUpdate();
		clearRetiredReaderKeys();
	}, []);

	return (
		// Staging wraps the share handler: a share received while the app was
		// closed parses before any page mounts, and its Add book page has to have
		// somewhere to live.
		<ImportStagingProvider>
			<FileDropProvider>
				<HardwareBack />
				<ShareIntentHandler />
				<Toaster dark={isDarkTheme(theme)} />
				<WhatsNewModal />
				<PushOfferDialog />
				<CommandPalette
					onSearchEverywhere={(q) => router.navigate({ to: "/tabs/library/search", search: { q } })}
				/>
				<ShortcutSheet />
				<MiniHost />
				<SessionSummarySheet />
				<TitleBar />
				{IS_DESKTOP && <DesktopShellSync />}
				{isFullScreen ? (
					<Outlet />
				) : (
					<AppShell>
						<Outlet />
					</AppShell>
				)}
			</FileDropProvider>
		</ImportStagingProvider>
	);
}
