import { Button } from "@lesefluss/ui/button";
import { SegmentedControl, type SegmentedOption } from "@lesefluss/ui/segmented-control";
import { sizeLabel, totalSize } from "@/components/download-size-confirm";
import type { ImportMode } from "@/services/connectors/storage-import";
import type { StorageFile } from "@/services/connectors/storage-source";

const IMPORT_MODES: readonly SegmentedOption<ImportMode>[] = [
	{ value: "stream", label: "Stream" },
	{ value: "download", label: "Download" },
];

/** The line under the mode: what it does, what a download takes, or why nothing can be imported here. */
export function footerHint({
	mode,
	files,
	picked,
	hasMore,
	loading,
	hasFolders,
}: {
	mode: ImportMode;
	files: StorageFile[];
	picked: StorageFile[];
	hasMore: boolean;
	loading: boolean;
	hasFolders: boolean;
}): { text: string; isBlocked: boolean } {
	if (!loading && files.length === 0) {
		return {
			text: hasFolders
				? "No books here to import. Open a folder to pick from it."
				: "No books here to import.",
			isBlocked: true,
		};
	}
	if (mode === "stream") {
		return {
			text: "Comics and PDFs read from your storage, nothing kept here. Other books download.",
			isBlocked: false,
		};
	}
	const counted = picked.length > 0 ? picked : files;
	const total = totalSize(counted.map((f) => f.size));
	const size = sizeLabel({
		...total,
		isPartial: total.isPartial || (picked.length === 0 && hasMore),
	});
	const what = picked.length > 0 ? `${picked.length} picked` : "This folder";
	return { text: `Kept on this device to read offline. ${what}: ${size}.`, isBlocked: false };
}

/** The bar under the list: how to import, then the folder or the picked files. */
export function ImportFooter({
	mode,
	onModeChange,
	files,
	picked,
	hasMore,
	loading,
	hasFolders,
	isOpds,
	onImportAll,
	onImportPicked,
}: {
	mode: ImportMode;
	onModeChange: (mode: ImportMode) => void;
	files: StorageFile[];
	picked: StorageFile[];
	hasMore: boolean;
	loading: boolean;
	hasFolders: boolean;
	isOpds: boolean;
	onImportAll: () => void;
	onImportPicked: () => void;
}) {
	const hint = footerHint({ mode, files, picked, hasMore, loading, hasFolders });
	return (
		<div className="flex flex-col gap-3 md:flex-row md:items-center md:gap-6">
			<div className="flex min-w-0 flex-col gap-2 md:flex-1">
				<SegmentedControl
					aria-label="How to import"
					value={mode}
					onValueChange={onModeChange}
					options={IMPORT_MODES}
					className="md:w-fit"
					itemClassName="md:min-w-28"
					data-testid="storage-import-mode"
				/>
				<p
					className="m-0 text-muted-foreground text-xs"
					role="status"
					data-testid="storage-import-hint"
				>
					{hint.text}
				</p>
			</div>
			<div className="flex shrink-0 gap-2">
				<Button
					variant="outline"
					className="flex-1 md:flex-none"
					disabled={hint.isBlocked || loading}
					onClick={onImportAll}
					aria-label={isOpds ? "Import all as one collection" : "Import folder as one collection"}
				>
					{isOpds ? "Import all" : "Import folder"}
				</Button>
				<Button
					className="flex-1 md:flex-none"
					disabled={picked.length === 0}
					onClick={onImportPicked}
				>
					{picked.length > 0 ? `Import ${picked.length}` : "Import"}
				</Button>
			</div>
		</div>
	);
}
