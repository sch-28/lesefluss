import { cn } from "@lesefluss/ui/utils";
import { ChevronRight, FileText, Folder, Loader2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { extensionOf } from "@/services/connectors/formats";
import type { FolderStats, StorageFile, StorageFolder } from "@/services/connectors/storage-source";
import { formatBytes } from "@/utils/format-bytes";
import { folderSummary, itemCount } from "./folder-summary";
import type { InViewLoad } from "./use-in-view-loads";

/** A row's lazily loaded part: the ref that starts it once in view, and what it gave. */
export type LazyPart<T> = { ref: (el: Element | null) => void; loaded: InViewLoad<T> | undefined };

export function FolderRow({
	folder,
	stats,
	disabled,
	onOpen,
}: {
	folder: StorageFolder;
	stats: LazyPart<FolderStats> | null;
	disabled: boolean;
	onOpen: () => void;
}) {
	const loaded = stats?.loaded;
	const isCounting = !!stats && loaded === undefined;
	const sub = stats
		? loaded?.status === "done"
			? folderSummary(loaded.value)
			: loaded?.status === "failed"
				? "Size unknown"
				: null
		: folder.count !== undefined
			? itemCount(folder.count)
			: null;
	return (
		<button
			ref={stats?.ref}
			type="button"
			className={cn(LIST_ROW, "w-full text-left hover:bg-muted")}
			onClick={onOpen}
			disabled={disabled}
			data-testid="storage-folder"
		>
			<Folder className="shrink-0 text-muted-foreground" />
			<div className="min-w-0 flex-1">
				<div className={cn("truncate", LIST_ROW_LABEL)}>{folder.name}</div>
				{/* A row that will get a sub line keeps its line's height from the start, so the list does not shift. */}
				{isCounting ? (
					<div
						className={cn("flex h-4 items-center", LIST_ROW_SUB)}
						data-testid="storage-folder-counting"
					>
						<Loader2 className="size-3 animate-spin" aria-label="Counting" />
					</div>
				) : (
					sub && (
						<div className={cn("h-4 truncate", LIST_ROW_SUB)} data-testid="storage-folder-stats">
							{sub}
						</div>
					)
				)}
			</div>
			<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
		</button>
	);
}

export function FileRow({
	file,
	checked,
	inLibrary,
	inLibraryLabel = "In your library",
	disabled,
	onToggle,
	preview,
}: {
	file: StorageFile;
	checked: boolean;
	inLibrary: boolean;
	inLibraryLabel?: string;
	disabled: boolean;
	/** `extend`: a shift-click, which picks the range from the last row clicked. */
	onToggle: (extend: boolean) => void;
	preview: LazyPart<string | null> | null;
}) {
	const blocked = !!file.unavailable || inLibrary;
	// The change event carries no modifier keys; the press before it does (a label's forwarded click may not).
	const shiftClick = useRef(false);
	const format = extensionOf(file.name).toUpperCase();
	const detail = inLibrary
		? inLibraryLabel
		: file.size !== null
			? formatBytes(file.size)
			: "Size unknown";
	const sub = file.unavailable ? file.unavailable : format ? `${format} · ${detail}` : detail;
	const cover = preview?.loaded?.status === "done" ? preview.loaded.value : null;
	return (
		<label
			ref={preview?.ref}
			className={cn(LIST_ROW, blocked ? "opacity-60" : "cursor-pointer hover:bg-muted")}
			data-testid="storage-file"
			onMouseDown={(e) => {
				shiftClick.current = e.shiftKey;
				if (e.shiftKey) e.preventDefault();
			}}
			onKeyDown={() => {
				shiftClick.current = false;
			}}
		>
			<input
				type="checkbox"
				className="size-5 shrink-0 accent-primary"
				checked={checked && !blocked}
				disabled={blocked || disabled}
				onChange={() => onToggle(shiftClick.current)}
			/>
			{/* Every file row keeps the cover's box, so names line up with or without a preview. */}
			<span className="flex h-10 w-7 shrink-0 items-center justify-center overflow-hidden rounded-sm">
				{cover ? (
					<img
						src={cover}
						alt=""
						draggable={false}
						className="size-full object-cover"
						data-testid="storage-file-cover"
					/>
				) : preview && !preview.loaded ? (
					<span
						className="size-full animate-pulse rounded-sm bg-muted"
						data-testid="storage-file-cover-loading"
					/>
				) : (
					<FileText className="size-5 text-muted-foreground" />
				)}
			</span>
			<div className="min-w-0 flex-1">
				<div className={cn("truncate", LIST_ROW_LABEL)}>{file.name}</div>
				<div className={LIST_ROW_SUB}>{sub}</div>
			</div>
		</label>
	);
}

/** Picks every importable file of the folder, or with all picked, none. */
export function PickAllRow({
	state,
	busy,
	disabled,
	onToggle,
}: {
	state: "all" | "some" | "none";
	busy: boolean;
	disabled: boolean;
	onToggle: () => void;
}) {
	const box = useRef<HTMLInputElement>(null);
	// Every render: a click clears the browser's own indeterminate flag even when the state stays "some".
	useEffect(() => {
		if (box.current) box.current.indeterminate = state === "some";
	});
	return (
		<label
			className={cn(LIST_ROW, disabled ? "opacity-60" : "cursor-pointer hover:bg-muted")}
			data-testid="storage-pick-all"
		>
			<input
				ref={box}
				type="checkbox"
				className="size-5 shrink-0 accent-primary"
				checked={state === "all"}
				disabled={disabled || busy}
				onChange={onToggle}
			/>
			{/* The file rows' cover box, so the label lines up with their names. */}
			<span className="w-7 shrink-0" />
			<span className={cn("flex-1", LIST_ROW_LABEL)}>Select all</span>
			{busy && (
				<Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Listing" />
			)}
		</label>
	);
}
