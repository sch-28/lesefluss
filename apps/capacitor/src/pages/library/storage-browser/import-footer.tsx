import { Button } from "@lesefluss/ui/button";
import type { StorageFile } from "@/services/connectors/storage-source";
import { formatBytes } from "@/utils/format-bytes";
import { formatCount } from "@/utils/format-number";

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

/** "86 picked · 23.4 GB"; sizes the listing did not give count as unknown, so "over". */
export function pickedLine(picked: StorageFile[]): string {
	const known = picked.filter((f) => f.size !== null);
	const bytes = known.reduce((sum, f) => sum + (f.size ?? 0), 0);
	const count = `${formatCount(picked.length)} picked`;
	if (known.length === 0) return count;
	return `${count} · ${known.length < picked.length ? "over " : ""}${formatBytes(bytes)}`;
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
	const [count, size] = picked.length > 0 ? pickedLine(picked).split(" · ") : ["None picked"];
	return (
		<div className="flex items-center gap-3" data-testid="storage-import-footer">
			{/* Count and size wrap onto two lines beside the buttons on a phone rather than cut the size. */}
			<p className="m-0 min-w-0 flex-1 text-muted-foreground text-sm leading-tight" role="status">
				<span className="whitespace-nowrap">{count}</span>
				{size && (
					<>
						{" "}
						<span className="whitespace-nowrap">· {size}</span>
					</>
				)}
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
					{picked.length > 0 ? `Import ${formatCount(picked.length)}` : "Import"}
				</Button>
			</div>
		</div>
	);
}
