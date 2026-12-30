import { COLLECTION_NAME_MAX } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { Label } from "@lesefluss/ui/label";
import { SegmentedControl, type SegmentedOption } from "@lesefluss/ui/segmented-control";
import { useEffect, useId, useState } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { sizeLabel, totalSize } from "@/components/download-size-confirm";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import type { ImportMode } from "@/services/connectors/storage-import";
import type { StorageFile } from "@/services/connectors/storage-source";
import { bookCount } from "../bulk-summary";
import { useLibraryRefreshLabel, watchCheckWhen } from "../library-refresh-label";

export type ImportKind = "collection" | "series" | "none";
export type ImportDisplay = "card" | "shelf";

export type ImportSettings = {
	name: string;
	kind: ImportKind;
	display: ImportDisplay;
	mode: ImportMode;
	watch: boolean;
};

/** What the sheet is asked about: the files, and whether they are a whole folder. */
export type ImportRequest = {
	scope: "folder" | "picked";
	files: StorageFile[];
	defaultName: string;
	/** Set when the folder can be watched: a folder import, not a search. */
	folderPath: string | null;
};

const KIND_OPTIONS: readonly SegmentedOption<ImportKind>[] = [
	{ value: "collection", label: "Collection" },
	{ value: "series", label: "Series" },
	{ value: "none", label: "Just books" },
];

const DISPLAY_OPTIONS: readonly SegmentedOption<ImportDisplay>[] = [
	{ value: "card", label: "One card" },
	{ value: "shelf", label: "Shelf" },
];

function initialSettings(request: ImportRequest): ImportSettings {
	return {
		name: request.defaultName,
		kind: request.scope === "folder" ? "collection" : "none",
		display: "card",
		mode: "stream",
		watch: false,
	};
}

/**
 * The settings an import runs with, asked before anything is fetched (LESE-371).
 * `intoName`: the collection the files join, which leaves only how to get them.
 */
export function ImportSheet({
	request,
	intoName,
	onCancel,
	onConfirm,
}: {
	request: ImportRequest | null;
	intoName?: string;
	onCancel: () => void;
	onConfirm: (settings: ImportSettings) => void;
}) {
	return (
		<SheetOrDialog
			open={request !== null}
			onOpenChange={(open) => {
				if (!open) onCancel();
			}}
			title={request?.scope === "folder" ? "Import folder" : "Import books"}
		>
			{request && (
				<ImportForm
					request={request}
					intoName={intoName}
					onCancel={onCancel}
					onConfirm={onConfirm}
				/>
			)}
		</SheetOrDialog>
	);
}

function ImportForm({
	request,
	intoName,
	onCancel,
	onConfirm,
}: {
	request: ImportRequest;
	intoName: string | undefined;
	onCancel: () => void;
	onConfirm: (settings: ImportSettings) => void;
}) {
	const id = useId();
	const refreshLabel = useLibraryRefreshLabel();
	const [settings, setSettings] = useState(() => initialSettings(request));
	useEffect(() => setSettings(initialSettings(request)), [request]);
	const set = <K extends keyof ImportSettings>(key: K, value: ImportSettings[K]) =>
		setSettings((s) => ({ ...s, [key]: value }));

	const count = request.files.length;
	const size = sizeLabel(totalSize(request.files.map((f) => f.size)));
	const isInto = intoName !== undefined;
	const hasCollection = !isInto && settings.kind !== "none";
	// A watched folder fills its collection, so books on their own cannot be watched.
	const canWatch = request.scope === "folder" && request.folderPath !== null && hasCollection;
	const name = settings.name.trim();
	const canImport = count > 0 && (!hasCollection || name !== "");

	const confirm = () => {
		if (!canImport) return;
		onConfirm({ ...settings, name, watch: canWatch && settings.watch });
	};

	return (
		<form
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(e) => {
				e.preventDefault();
				confirm();
			}}
			data-testid="storage-import-sheet"
		>
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
				{isInto ? (
					<p className="m-0 text-muted-foreground text-sm" data-testid="storage-import-into">
						{count === 1 ? "It joins" : "They join"} {intoName || "this collection"}.
					</p>
				) : (
					<div className="flex flex-col gap-2">
						<span className="font-medium text-sm">Add as</span>
						<SegmentedControl
							aria-label="Add as"
							value={settings.kind}
							onValueChange={(kind) => set("kind", kind)}
							options={KIND_OPTIONS}
						/>
					</div>
				)}
				{hasCollection && (
					<>
						<div className="flex flex-col gap-2">
							<Label htmlFor={`${id}-name`}>Name</Label>
							<InputHitArea>
								<Input
									id={`${id}-name`}
									value={settings.name}
									maxLength={COLLECTION_NAME_MAX}
									placeholder={settings.kind === "series" ? "Series name" : "Collection name"}
									enterKeyHint="done"
									onChange={(e) => set("name", e.target.value)}
								/>
							</InputHitArea>
						</div>
						<div className="flex flex-col gap-2">
							<span className="font-medium text-sm">Show in library as</span>
							<SegmentedControl
								aria-label="Show in library as"
								value={settings.display}
								onValueChange={(display) => set("display", display)}
								options={DISPLAY_OPTIONS}
							/>
						</div>
					</>
				)}
				<div className="flex flex-col gap-2">
					<span className="font-medium text-sm">Get the files</span>
					<SegmentedControl
						aria-label="Get the files"
						value={settings.mode}
						onValueChange={(mode) => set("mode", mode)}
						options={[
							{ value: "stream", label: "Stream" },
							{ value: "download", label: `Download · ${size}` },
						]}
						data-testid="storage-import-mode"
					/>
					<p className="m-0 text-muted-foreground text-xs" data-testid="storage-import-hint">
						{settings.mode === "stream"
							? "Comics and PDFs read from your storage, nothing kept here. Other books download."
							: `Kept on this device to read offline: ${size}.`}
					</p>
				</div>
				{canWatch && (
					<div className="-mx-4">
						<ToggleRow
							id={`${id}-watch`}
							title="Watch for new files"
							subtitle={`Adds them to ${name || "it"} ${watchCheckWhen(refreshLabel)}`}
							checked={settings.watch}
							onCheckedChange={(watch) => set("watch", watch)}
						/>
					</div>
				)}
			</div>
			<div className="flex gap-2 border-border border-t p-4 md:justify-end">
				<Button type="button" variant="outline" className="flex-1 md:flex-none" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit" className="flex-1 md:flex-none" disabled={!canImport}>
					Import {bookCount(count)}
				</Button>
			</div>
		</form>
	);
}
