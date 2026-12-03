import { Button } from "@lesefluss/ui/button";
import { Link } from "@tanstack/react-router";
import { FolderSync } from "lucide-react";
import { useState } from "react";
import { useToast } from "@/components/toast";
import { useBLE } from "@/contexts/ble-context";
import { useSyncContext } from "@/contexts/sync-context";
import { unwatchFolder } from "@/services/connectors/folder-watch";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Collection } from "@/services/db/schema";

/** The library's refresh action: "Sync" when there is something to sync with, else "Check folders". */
export function useLibraryRefreshLabel(): "Sync" | "Check folders" {
	const { isLoggedIn } = useSyncContext();
	const { isConnected } = useBLE();
	return isConnected || isLoggedIn ? "Sync" : "Check folders";
}

export function watchCheckWhen(refreshLabel: string): string {
	return `when the app opens or you tap ${refreshLabel} in the library`;
}

/** On a watched folder's collection: where new books come from, and why this device adds none when its connection is not set up here. */
export function WatchedFolderNote({ collection }: { collection: Collection }) {
	const { data: connections } = connectorHooks.useConnections();
	const { showToast } = useToast();
	const refreshLabel = useLibraryRefreshLabel();
	const [isStopping, setIsStopping] = useState(false);
	if (!collection.watched || !collection.sourceConnectorId) return null;
	const connection = connections?.find((c) => c.id === collection.sourceConnectorId);
	const isHere = !!connection?.connectedHere;
	const label = connection?.label ?? "your storage";
	const stop = async () => {
		setIsStopping(true);
		try {
			await unwatchFolder(collection.id);
		} catch {
			showToast("Could not stop watching. Try again.", "danger");
		} finally {
			setIsStopping(false);
		}
	};
	return (
		<div
			className="mt-4 flex min-h-10 items-start gap-2 rounded-md bg-muted p-3 text-muted-foreground text-sm"
			data-testid="watched-folder-note"
		>
			<FolderSync className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
			<span className="min-w-0 flex-1">
				{connections === undefined ? null : isHere ? (
					<>
						New files in its folder in {label} are added {watchCheckWhen(refreshLabel)}.
					</>
				) : (
					<>
						Watches a folder in {label}, which isn't set up on this device, so no new files are
						added here.{" "}
						<Link to="/tabs/settings/storage" className="touch-hit text-primary underline">
							Your storage
						</Link>
					</>
				)}
			</span>
			<Button
				variant="ghost"
				size="sm"
				className="-my-1 shrink-0"
				disabled={isStopping}
				onClick={() => void stop()}
			>
				Stop watching
			</Button>
		</div>
	);
}
