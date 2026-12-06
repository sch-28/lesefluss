import { Button } from "@lesefluss/ui/button";
import type { StorageFile } from "@/services/connectors/storage-source";

/** Why the folder can't be imported, shown as the buttons' tooltip; null when it can. */
export function blockedReason({
	files,
	loading,
	hasFolders,
}: {
	files: StorageFile[];
	loading: boolean;
	hasFolders: boolean;
}): string | null {
	if (loading || files.length > 0) return null;
	return hasFolders
		? "No books here to import. Open a folder to pick from it."
		: "No books here to import.";
}

/** The bar under the list: how many are picked, and the two ways to import. */
export function ImportFooter({
	files,
	picked,
	loading,
	hasFolders,
	isOpds,
	onImportAll,
	onImportPicked,
}: {
	files: StorageFile[];
	picked: StorageFile[];
	loading: boolean;
	hasFolders: boolean;
	isOpds: boolean;
	onImportAll: () => void;
	onImportPicked: () => void;
}) {
	const blocked = blockedReason({ files, loading, hasFolders });
	const count = picked.length > 0 ? `${picked.length} picked` : "None picked";
	return (
		<div className="flex items-center gap-3" data-testid="storage-import-footer">
			<p className="m-0 min-w-0 flex-1 truncate text-muted-foreground text-sm" role="status">
				{count}
			</p>
			{/* A disabled button gets no hover, so the reason sits on its wrapper. */}
			<div
				className="flex shrink-0 gap-2"
				title={blocked ?? undefined}
				data-testid="storage-import-buttons"
			>
				<Button
					variant="outline"
					disabled={blocked !== null || loading}
					onClick={onImportAll}
					aria-description={blocked ?? undefined}
				>
					{isOpds ? "Import all" : "Import folder"}
				</Button>
				<Button disabled={picked.length === 0} onClick={onImportPicked}>
					{picked.length > 0 ? `Import ${picked.length}` : "Import"}
				</Button>
			</div>
		</div>
	);
}
