import { Button } from "@lesefluss/ui/button";
import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import { HardDrive, MonitorSmartphone, Plus, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { ConnectionSheet } from "@/components/connectors/connection-sheet";
import { PairDialog, type PairStart } from "@/components/connectors/pair-dialog";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { CONNECTOR_KIND_LABEL, type Connection } from "@/services/connectors/connections";
import { KEYS_STAY_IN_TAB, SECURE_STORE_AVAILABLE } from "@/services/connectors/secure-store";
import { IN_BROWSER, WEB_PROVIDERS_IN_WORDS } from "@/services/connectors/web-connections";
import { queryHooks } from "@/services/db/hooks";
import { onPendingPairCode, takePendingPairCode } from "@/services/pairing";

export const Route = createFileRoute("/tabs/settings/storage")({
	component: StorageSettings,
});

type SheetState = { open: false } | { open: true; existing?: Connection };

function StorageSettings() {
	const { data: settings } = queryHooks.useSettings();
	const saveSettings = queryHooks.useSaveSettings();
	const enabled = settings?.useOwnStorage ?? false;
	const { data: connections } = queryHooks.useConnections();
	const remove = queryHooks.useRemoveConnection();
	const forget = queryHooks.useForgetConnectionKeys();
	const [sheet, setSheet] = useState<SheetState>({ open: false });
	const [removing, setRemoving] = useState<Connection | null>(null);
	const [pair, setPair] = useState<PairStart | null>(null);

	// A scanned /pair link lands here; the code is taken once and never stored.
	useEffect(() => {
		const take = () => {
			const code = takePendingPairCode();
			if (code) setPair({ mode: "enter", code });
		};
		take();
		return onPendingPairCode(take);
	}, []);

	const confirmRemove = () => {
		if (!removing) return;
		const label = removing.label;
		remove.mutate(removing.id, {
			onSuccess: () => toast.success(`${label} removed. Your files are untouched.`),
			onError: () => toast.error(`Could not remove ${label}`),
		});
	};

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

				{enabled && (
					<SettingsSection title="Connections">
						{connections?.length === 0 && (
							<p className="m-0 px-4 py-3 text-muted-foreground text-sm">No connections yet.</p>
						)}
						{connections?.map((c) => (
							<ConnectionRow
								key={c.id}
								connection={c}
								onSetUp={() => setSheet({ open: true, existing: c })}
								onFromDevice={() => setPair({ mode: "choose" })}
								onRemove={() => setRemoving(c)}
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
							</div>
						)}
						<p className="m-0 px-4 py-3 text-muted-foreground text-xs">
							Lesefluss only reads your storage. It never changes or deletes your files.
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
			<ConfirmDialog
				open={removing !== null}
				onOpenChange={(open) => {
					if (!open) setRemoving(null);
				}}
				title={`Remove ${removing?.label ?? "connection"}?`}
				description="Its keys are deleted from this device and it is removed from your other devices. Nothing in your storage changes."
				confirmLabel="Remove"
				destructive
				onConfirm={confirmRemove}
			/>
		</div>
	);
}

function ConnectionRow({
	connection: c,
	onSetUp,
	onFromDevice,
	onRemove,
	onForget,
}: {
	connection: Connection;
	onSetUp: () => void;
	onFromDevice: () => void;
	onRemove: () => void;
	onForget: () => void;
}) {
	const canSetUp = !c.connectedHere && SECURE_STORE_AVAILABLE && (!IN_BROWSER || c.kind === "s3");
	return (
		<div className={cn(LIST_ROW, "pr-1")} data-testid="connection-row">
			<div className="min-w-0 flex-1">
				<div className={cn("truncate", LIST_ROW_LABEL)}>{c.label}</div>
				<div className={cn("truncate", LIST_ROW_SUB)}>
					{CONNECTOR_KIND_LABEL[c.kind]} · {c.displayHost}
					{c.plainHttp && " · unencrypted"}
				</div>
				<div className={cn(LIST_ROW_SUB, c.connectedHere ? "text-success" : undefined)}>
					{connectedText(c)}
				</div>
			</div>
			{KEYS_STAY_IN_TAB && c.connectedHere && (
				<Button variant="ghost" size="sm" onClick={onForget}>
					Forget keys
				</Button>
			)}
			{canSetUp && (
				<>
					<Button variant="ghost" size="sm" onClick={onFromDevice}>
						Get from device
					</Button>
					<Button variant="ghost" size="sm" onClick={onSetUp}>
						Set up
					</Button>
				</>
			)}
			<Button variant="ghost" size="icon" aria-label={`Remove ${c.label}`} onClick={onRemove}>
				<Trash2 />
			</Button>
		</div>
	);
}

function connectedText(c: Connection): string {
	if (!c.connectedHere) return "Not connected here";
	if (!KEYS_STAY_IN_TAB) return "Connected on this device";
	return c.keysRemembered
		? "Connected · keys remembered on this browser"
		: "Connected · keys kept until this tab closes";
}
