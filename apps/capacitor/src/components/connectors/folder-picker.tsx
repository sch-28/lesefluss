import { Button } from "@lesefluss/ui/button";
import { HeaderAction } from "@lesefluss/ui/header-action";
import { cn } from "@lesefluss/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2 } from "lucide-react";
import { type Ref, useEffect, useRef, useState } from "react";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { FolderRow } from "@/pages/library/storage-browser/entry-rows";
import { storageSourceFor } from "@/services/connectors/storage-import";

/**
 * A folder as the user reads it: its whole path below the connection's own folder (`root`),
 * so two same-named subfolders differ (L-46) and the connection's folder itself is the top.
 */
export function folderText(folder: string, root = ""): string {
	const below = root && folder.startsWith(root) ? folder.slice(root.length) : folder;
	return below.split("/").filter(Boolean).join(" / ") || "Top folder";
}

function useConnectionSource(connectionId: string | null) {
	return useQuery({
		queryKey: ["connector-source", connectionId],
		queryFn: () => storageSourceFor(connectionId as string),
		staleTime: Number.POSITIVE_INFINITY,
		enabled: connectionId !== null,
	});
}

/** The folder a connection's browsing starts at, which its folder paths begin with; "" until known. */
export function useConnectionRoot(connectionId: string | null): string {
	return useConnectionSource(connectionId).data?.root ?? "";
}

/** The folder a place into a connection uses, and the button to change it: one row in every place sheet. */
export function FolderChoiceRow({
	connectionId,
	folder,
	connectionLabel,
	onChange,
	buttonRef,
}: {
	connectionId: string;
	folder: string;
	connectionLabel: string;
	onChange: () => void;
	buttonRef?: Ref<HTMLButtonElement>;
}) {
	const root = useConnectionRoot(connectionId);
	return (
		<div className="flex min-h-12 items-center justify-between gap-3 py-2">
			<p className={cn(LIST_ROW_SUB, "m-0 min-w-0 break-words")}>
				Folder: {folderText(folder, root)}
			</p>
			<Button
				ref={buttonRef}
				variant="outline"
				size="sm"
				className="shrink-0"
				aria-label={`Change folder in ${connectionLabel}`}
				onClick={onChange}
			>
				Change folder
			</Button>
		</div>
	);
}

/** The storage browser's folders, without files: walk in, then "Use this folder". */
export function FolderPicker({
	connectionId,
	onBack,
	onPick,
}: {
	connectionId: string;
	onBack: () => void;
	onPick: (folder: string) => void;
}) {
	const [trail, setTrail] = useState<{ location: string; name: string }[]>([]);
	const source = useConnectionSource(connectionId);
	const root = source.data?.root;
	const location = trail.at(-1)?.location ?? root;
	const page = useQuery({
		queryKey: ["connector-folders", connectionId, location],
		queryFn: () => {
			if (!source.data || location === undefined) throw new Error("SOURCE_NOT_SET_UP");
			return source.data.list(location);
		},
		enabled: !!source.data && location !== undefined,
	});
	const folders = page.data?.entries.filter((e) => e.kind === "folder") ?? [];
	const failed = source.isError || page.isError;
	const isLoading = !failed && (source.isPending || page.isPending);
	const backButton = useRef<HTMLButtonElement>(null);
	// The view swaps inside the sheet; focus would otherwise fall to the page.
	useEffect(() => backButton.current?.focus(), []);

	return (
		<div className="flex min-h-0 flex-col">
			<div className="flex min-h-12 items-center gap-2 px-4">
				<HeaderAction
					ref={backButton}
					aria-label={trail.length > 0 ? "Up one folder" : "Back to the places"}
					onClick={() => (trail.length > 0 ? setTrail((t) => t.slice(0, -1)) : onBack())}
				>
					<ArrowLeft />
				</HeaderAction>
				<p className={cn(LIST_ROW_LABEL, "m-0 min-w-0 flex-1 truncate")}>
					{trail.length > 0 ? trail.map((t) => t.name).join(" / ") : "Top folder"}
				</p>
			</div>
			<div className="min-h-[40vh] overflow-y-auto">
				{isLoading && (
					<div className="flex h-[40vh] items-center justify-center">
						<Loader2 className="size-5 animate-spin text-muted-foreground" aria-label="Loading" />
					</div>
				)}
				{failed && (
					<div className="flex flex-col items-start gap-2 px-4 py-3">
						<p role="alert" className="m-0 text-destructive text-sm">
							The folders couldn't be listed.
						</p>
						<Button
							variant="outline"
							size="sm"
							onClick={() => void (source.isError ? source.refetch() : page.refetch())}
						>
							Try again
						</Button>
					</div>
				)}
				{!isLoading && !failed && folders.length === 0 && (
					<p className="m-0 px-4 py-3 text-muted-foreground text-sm">No folders in here.</p>
				)}
				{folders.map(
					(folder) =>
						folder.kind === "folder" && (
							<FolderRow
								key={folder.key}
								folder={folder}
								stats={null}
								disabled={false}
								onOpen={() =>
									setTrail((t) => [...t, { location: folder.location, name: folder.name }])
								}
							/>
						),
				)}
				{page.data?.cursor && (
					<p className="m-0 px-4 py-3 text-muted-foreground text-xs">
						More folders than shown here. Open a folder to narrow it down.
					</p>
				)}
			</div>
			<div className="flex flex-col-reverse gap-2 border-border border-t px-4 pt-3 pb-4 sm:flex-row sm:justify-end">
				<Button variant="outline" onClick={onBack}>
					Cancel
				</Button>
				<Button
					disabled={location === undefined || failed}
					// The top folder as "", so it reads "Top folder" whatever the connection's root.
					onClick={() => location !== undefined && onPick(trail.length > 0 ? location : "")}
				>
					Use this folder
				</Button>
			</div>
		</div>
	);
}
