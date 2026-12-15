import { Button } from "@lesefluss/ui/button";
import { HardDrive, MonitorSmartphone, Plus, Share2 } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { ConnectionRemoveConfirm } from "@/components/connectors/connection-remove-confirm";
import { CONNECTION_ROW_HEIGHT, ConnectionRow } from "@/components/connectors/connection-row";
import { ConnectionSheet } from "@/components/connectors/connection-sheet";
import { NewBooksPlaceRow } from "@/components/connectors/new-books-place";
import { PairDialog, type PairStart } from "@/components/connectors/pair-dialog";
import { shareable } from "@/components/connectors/share-setup";
import { StoringTestDialog } from "@/components/connectors/storing-test-dialog";
import { PageBody } from "@/components/page-body";
import { ReservedCard } from "@/components/reserved-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { useSyncContext } from "@/contexts/sync-context";
import type { Connection } from "@/services/connectors/connections";
import { SECURE_STORE_AVAILABLE } from "@/services/connectors/secure-store";
import { IN_BROWSER, WEB_PROVIDERS_IN_WORDS } from "@/services/connectors/web-connections";
import { queryHooks } from "@/services/db/hooks";
import { useServerMovesPlaces } from "@/services/db/hooks/use-server-moves-places";
import { useServerSharesConnectors } from "@/services/db/hooks/use-server-shares-connectors";
import { onPendingPairCode, takePendingPairCode } from "@/services/pairing";

type SheetState = { open: false } | { open: true; existing?: Connection };

export default function StorageSettings() {
	const { data: settings } = queryHooks.useSettings();
	const saveSettings = queryHooks.useSaveSettings();
	const enabled = settings?.useOwnStorage ?? false;
	const { data: connections } = queryHooks.useConnections();
	const forget = queryHooks.useForgetConnectionKeys();
	const [sheet, setSheet] = useState<SheetState>({ open: false });
	const [removing, setRemoving] = useState<Connection | null>(null);
	const [testingStoring, setTestingStoring] = useState<Connection | null>(null);
	const [pair, setPair] = useState<PairStart | null>(null);
	const serverShares = useServerSharesConnectors();
	const { isLoggedIn } = useSyncContext();
	const serverMovesPlaces = useServerMovesPlaces();
	const canShare = serverShares && shareable(connections ?? []).length > 0;

	// A scanned /pair link lands here; the code is taken once and never stored.
	useEffect(() => {
		const take = () => {
			const code = takePendingPairCode();
			if (code) setPair({ mode: "enter", code });
		};
		take();
		return onPendingPairCode(take);
	}, []);

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Your storage" icon={HardDrive} />
			<PageBody width="text">
				<SettingsSection>
					<ToggleRow
						id="use-own-storage"
						title="Use your own storage"
						subtitle="Import and read from your S3 bucket or OPDS server. Files and keys never pass through Lesefluss. On this device only."
						checked={enabled}
						onCheckedChange={(v) => saveSettings.mutate({ useOwnStorage: v })}
					/>
				</SettingsSection>

				{IN_BROWSER && (
					<p className="m-0 px-4 text-muted-foreground text-sm">
						In the browser, you can connect S3 storage at {WEB_PROVIDERS_IN_WORDS}. OPDS catalogs
						and other hosts connect in the Android and desktop apps.
					</p>
				)}

				{!SECURE_STORE_AVAILABLE && (
					<p className="m-0 px-4 text-muted-foreground text-sm">
						Connections are set up in the Android app. Keys stay on the device that set them up, so
						here they show as not connected.
					</p>
				)}

				<SettingsSection title="New books">
					<ReservedCard isPending={connections === undefined} height={CONNECTION_ROW_HEIGHT}>
						{connections && (
							<NewBooksPlaceRow
								connections={enabled ? connections : []}
								isSignedIn={isLoggedIn}
								serverMovesPlaces={serverMovesPlaces}
							/>
						)}
					</ReservedCard>
				</SettingsSection>

				{enabled && (
					<SettingsSection title="Connections">
						<ReservedCard isPending={connections === undefined} height={CONNECTION_ROW_HEIGHT}>
							{connections?.length === 0 && (
								<p className="m-0 px-4 py-3 text-muted-foreground text-sm">No connections yet.</p>
							)}
						</ReservedCard>
						{connections?.map((c) => (
							<ConnectionRow
								key={c.id}
								connection={c}
								onSetUp={() => setSheet({ open: true, existing: c })}
								onEdit={() => setSheet({ open: true, existing: c })}
								onFromDevice={() => setPair({ mode: "choose" })}
								onRemove={() => setRemoving(c)}
								onTestStoring={() => setTestingStoring(c)}
								onShare={
									serverShares ? () => setPair({ mode: "share", preselect: c.id }) : undefined
								}
								onForget={() =>
									forget.mutate(c.id, {
										onSuccess: () => toast.success(`Keys for ${c.label} forgotten on this browser`),
										onError: () => toast.error(`Could not forget the keys for ${c.label}`),
									})
								}
							/>
						))}
						{SECURE_STORE_AVAILABLE && (
							<div className="flex flex-col gap-2 p-3 md:flex-row">
								<Button
									variant="outline"
									className="w-full md:w-fit"
									onClick={() => setSheet({ open: true })}
								>
									<Plus /> Add connection
								</Button>
								<Button
									variant="outline"
									className="w-full md:w-fit"
									onClick={() => setPair({ mode: "choose" })}
								>
									<MonitorSmartphone /> Connect another device
								</Button>
								{canShare && (
									<Button
										variant="outline"
										className="w-full md:w-fit"
										onClick={() => setPair({ mode: "share" })}
									>
										<Share2 /> Share with someone
									</Button>
								)}
							</div>
						)}
						<p className="m-0 px-4 py-3 text-muted-foreground text-xs">
							Lesefluss writes to your storage only the books you move or send there, and removes a
							file there only when you ask. Test storing books, in a connection&apos;s ⋯ menu, puts
							one small test file in its folder, removes it again and says whether books can be
							stored there.
						</p>
					</SettingsSection>
				)}
			</PageBody>

			<ConnectionSheet
				open={sheet.open}
				existing={sheet.open ? sheet.existing : undefined}
				onClose={() => setSheet({ open: false })}
			/>
			<PairDialog start={pair} connections={connections ?? []} onClose={() => setPair(null)} />
			<ConnectionRemoveConfirm connection={removing} onClose={() => setRemoving(null)} />
			<StoringTestDialog connection={testingStoring} onClose={() => setTestingStoring(null)} />
		</div>
	);
}
