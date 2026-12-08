import { createFileRoute, redirect } from "@tanstack/react-router";
import { AppWindow, Inbox, Monitor, Power } from "lucide-react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { PageBody } from "@/components/page-body";
import { DesktopAppMenuRow } from "@/components/settings/desktop-app-menu-row";
import { DesktopShortcutRow } from "@/components/settings/desktop-shortcut-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { type DesktopSettings, HAS_DESKTOP_BRIDGE } from "@/services/desktop";
import { useDesktopSettings } from "@/services/desktop/use-desktop-settings";

export const Route = createFileRoute("/tabs/settings/desktop")({
	beforeLoad: () => {
		if (!HAS_DESKTOP_BRIDGE) throw redirect({ to: "/tabs/settings", replace: true });
	},
	component: DesktopSettingsPage,
});

function DesktopSettingsPage() {
	const { settings, status, save, setAppMenu, appMenuPending } = useDesktopSettings();
	// Until the shell answers, assume a tray: the rows then only wait, never flash a warning.
	const hasTray = status?.tray ?? true;
	const set = (patch: Partial<DesktopSettings>, failure: string) =>
		save(patch).catch(() => toast.error(failure));

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Desktop" icon={Monitor} />
			<PageBody width="text">
				<SettingsSection title="Window">
					<ToggleRow
						id="desktop-run-in-background"
						icon={Inbox}
						title="Run in background"
						subtitle={
							hasTray
								? "Closing the window keeps Lesefluss in the tray. Quit from the tray menu."
								: "This desktop shows no tray icon, so closing the window quits Lesefluss. On GNOME, the AppIndicator extension adds one."
						}
						checked={hasTray && (settings?.runInBackground ?? false)}
						disabled={!settings || !hasTray}
						onCheckedChange={(on) => set({ runInBackground: on }, "Couldn't change the setting")}
					/>
					<ToggleRow
						id="desktop-launch-on-login"
						icon={Power}
						title="Start on login"
						subtitle={hasTray ? "Starts hidden in the tray." : "Opens Lesefluss when you log in."}
						checked={settings?.launchOnLogin ?? false}
						disabled={!settings}
						onCheckedChange={(on) =>
							set({ launchOnLogin: on }, "Couldn't set Lesefluss to start on login")
						}
					/>
					<ToggleRow
						id="desktop-system-title-bar"
						icon={AppWindow}
						title="Use the system title bar"
						subtitle="The desktop draws the window frame instead of Lesefluss. Takes effect after a restart."
						checked={settings?.useSystemTitleBar ?? false}
						disabled={!settings}
						onCheckedChange={(on) => set({ useSystemTitleBar: on }, "Couldn't change the setting")}
					/>
				</SettingsSection>

				<SettingsSection title="Shortcut">
					<DesktopShortcutRow
						accelerator={settings?.toggleHotkey}
						status={status?.hotkey}
						onChange={(toggleHotkey) => save({ toggleHotkey })}
					/>
				</SettingsSection>

				<DesktopAppMenuRow
					exists={status?.appMenu}
					pending={appMenuPending}
					onChange={(on) =>
						setAppMenu(on).catch(() =>
							toast.error(
								on
									? "Couldn't add Lesefluss to the app menu"
									: "Couldn't remove the app menu entry",
							),
						)
					}
				/>
			</PageBody>
		</div>
	);
}
