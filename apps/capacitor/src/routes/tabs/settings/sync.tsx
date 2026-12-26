import { Button } from "@lesefluss/ui/button";
import { createFileRoute } from "@tanstack/react-router";
import { Cloud, CloudCheck, LogOut, RefreshCw } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { NewBooksPlaceSection } from "@/components/connectors/new-books-place";
import { PageBody } from "@/components/page-body";
import { Section } from "@/components/section-header";
import { NavRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { CloudStorageSection } from "@/components/sync/cloud-storage";
import { DangerZone } from "@/components/sync/danger-zone";
import { DeleteAccountRow } from "@/components/sync/delete-account";
import { SignInPanel } from "@/components/sync/sign-in-panel";
import { toast } from "@/components/toast";
import { useSyncContext } from "@/contexts/sync-context";
import { queryHooks } from "@/services/db/hooks";
import { syncKeys } from "@/services/db/hooks/query-keys";
import { queryClient } from "@/services/query-client";
import { getCloudStorage, IS_WEB_BUILD } from "@/services/sync";
import { formatAgo } from "@/utils/date-utils";

export const Route = createFileRoute("/tabs/settings/sync")({
	// The Space section renders nothing until its query resolves; warming it keeps the page from shifting.
	loader: () =>
		queryClient.prefetchQuery({ queryKey: syncKeys.cloudStorage, queryFn: getCloudStorage }),
	component: SyncSettings,
});

function SyncSettings() {
	const { isLoggedIn, userEmail, isSyncing, lastSynced, syncError, logout, syncNow } =
		useSyncContext();
	const { data: settings } = queryHooks.useSettings();
	const saveSettings = queryHooks.useSaveSettings();
	const [confirmSignOut, setConfirmSignOut] = useState(false);

	const signOut = async () => {
		await logout();
		toast.success("Signed out. Your books stay on this device.");
	};

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Lesefluss cloud" icon={isLoggedIn ? CloudCheck : Cloud} />
			<PageBody width="text">
				{isLoggedIn ? (
					<>
						<SettingsSection title="Account">
							<div className="flex items-center gap-3 px-4 py-3">
								<CloudCheck className="size-5 text-muted-foreground" />
								<div className="flex-1">
									<div className="font-medium text-foreground text-sm">{userEmail}</div>
									<div className="text-muted-foreground text-xs">
										Last synced {lastSynced ? formatAgo(lastSynced) : "never"}
									</div>
								</div>
							</div>
							{syncError && <div className="px-4 py-2 text-destructive text-sm">{syncError}</div>}
							<div className="p-3">
								<Button
									variant="outline"
									className="w-full md:w-fit"
									onClick={syncNow}
									disabled={isSyncing}
								>
									<RefreshCw className={isSyncing ? "animate-spin" : ""} />
									{isSyncing ? "Syncing..." : "Sync now"}
								</Button>
							</div>
							{!IS_WEB_BUILD && (
								<>
									<NavRow
										icon={LogOut}
										title="Sign out"
										subtitle="Stops syncing on this device. Your books stay here."
										onClick={() => setConfirmSignOut(true)}
										inPlace
									/>
									<ConfirmDialog
										open={confirmSignOut}
										onOpenChange={setConfirmSignOut}
										title="Sign out?"
										description={`This device stops syncing with ${userEmail ?? "your account"}. Your books and progress stay here.`}
										confirmLabel="Sign out"
										onConfirm={signOut}
									/>
								</>
							)}
						</SettingsSection>

						<CloudStorageSection />

						<NewBooksPlaceSection />

						<SettingsSection title="What syncs">
							<p className="px-4 py-3 text-muted-foreground text-xs">
								Toggle off to stop this device from syncing that data. Existing cloud data stays
								put. To wipe data, use the Danger zone below.
							</p>
							<ToggleRow
								title="Highlights"
								subtitle="Highlights and notes inside books"
								checked={settings?.syncHighlights ?? true}
								onCheckedChange={(v) => saveSettings.mutate({ syncHighlights: v })}
							/>
							<ToggleRow
								title="Glossary entries"
								subtitle="Per-book and global glossary terms"
								checked={settings?.syncGlossary ?? true}
								onCheckedChange={(v) => saveSettings.mutate({ syncGlossary: v })}
							/>
							<ToggleRow
								title="Reading stats"
								subtitle="Sessions, streaks, and time-of-day data"
								checked={settings?.syncStats ?? true}
								onCheckedChange={(v) => saveSettings.mutate({ syncStats: v })}
							/>
						</SettingsSection>

						<DangerZone isSynced>
							<DeleteAccountRow />
						</DangerZone>
					</>
				) : (
					<>
						<SignInPanel
							benefit={
								IS_WEB_BUILD
									? "Sync your library, reading progress and highlights, and read books together with friends."
									: "Sync your library, reading progress and highlights across devices, and read books together with friends."
							}
						/>
						<Section title="On this device">
							<DangerZone isSynced={false} isInSection />
						</Section>
					</>
				)}
			</PageBody>
		</div>
	);
}
