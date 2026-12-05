import { FolderSync } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { LIST_ROW_SUB } from "@/components/list-row";
import {
	subscribeWatchStatus,
	unwatchFolder,
	type WatchStatus,
	watchFolder,
	watchStatusOf,
} from "@/services/connectors/folder-watch";
import { queryHooks } from "@/services/db/hooks";
import { useLibraryRefreshLabel, watchCheckWhen } from "../watched-folder-note";

function statusLine(status: WatchStatus | null): string | null {
	if (!status) return null;
	switch (status.kind) {
		case "checking":
			return "Looking for new files…";
		case "checked":
			if (status.failed > 0) return `${status.added} added, ${status.failed} couldn't be imported.`;
			return status.added > 0
				? `Added ${status.added === 1 ? "1 new book" : `${status.added} new books`}.`
				: "No new files.";
		case "not-here":
			return "Its connection isn't set up on this device.";
		case "unreachable":
			return "This folder couldn't be reached. Nothing changed.";
	}
}

/**
 * "Watch this folder" under a folder's listing: on, the folder's new files join
 * its collection when the app opens or the library refreshes; off, nothing
 * more is added and what was added stays.
 */
export function WatchFolderRow({
	connectionId,
	folderPath,
	folderName,
	disabled,
}: {
	connectionId: string;
	folderPath: string;
	folderName: string;
	disabled: boolean;
}) {
	const refreshLabel = useLibraryRefreshLabel();
	const { data: collections } = queryHooks.useCollections();
	const [isSaving, setIsSaving] = useState(false);
	const [failed, setFailed] = useState(false);
	const collection = collections?.find(
		(c) => c.sourceConnectorId === connectionId && c.sourcePath === folderPath,
	);
	const isWatched = !!collection?.watched;
	const status = useSyncExternalStore(
		subscribeWatchStatus,
		() => (collection ? watchStatusOf(collection.id) : null),
		() => null,
	);
	const target = collection?.name ?? (folderName || "Untitled");

	const toggle = async (on: boolean) => {
		setIsSaving(true);
		setFailed(false);
		try {
			if (on) await watchFolder({ connectorId: connectionId, path: folderPath }, target);
			else if (collection) await unwatchFolder(collection.id);
		} catch {
			setFailed(true);
		} finally {
			setIsSaving(false);
		}
	};

	const line = failed ? "Couldn't save that. Try again." : isWatched ? statusLine(status) : null;

	return (
		<div data-testid="watch-folder">
			<ToggleRow
				icon={FolderSync}
				title="Watch this folder"
				subtitle={`Add new files to "${target}" ${watchCheckWhen(refreshLabel)}`}
				checked={isWatched}
				disabled={disabled || isSaving || collections === undefined}
				onCheckedChange={(on) => void toggle(on)}
			/>
			{line && (
				<p
					className={`${LIST_ROW_SUB} m-0 pr-4 pb-2 pl-12`}
					role={failed || status?.kind === "unreachable" ? "alert" : "status"}
					data-testid="watch-folder-status"
				>
					{line}
				</p>
			)}
		</div>
	);
}
