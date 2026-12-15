import { Button } from "@lesefluss/ui/button";
import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { cn } from "@lesefluss/ui/utils";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FolderInput, Loader2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { NavRow } from "@/components/settings/settings-row";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import { FolderRow } from "@/pages/library/storage-browser/entry-rows";
import type { Connection } from "@/services/connectors/connections";
import { storageSourceFor } from "@/services/connectors/storage-import";
import {
	canStoreBooks,
	STORING_TEST_FIRST,
	type WriteAccess,
	writeAccess,
} from "@/services/connectors/write-access";
import {
	effectivePlace,
	type NewBooksPlace,
	setNewBooksPlace,
	useNewBooksPlace,
} from "@/services/files/default-place";
import { SignInForPlaces } from "./sign-in-for-places";

const SNAP_POINTS = drawerSnapPoints([1]);

type Option = { id: string; title: string; sub: string; place: NewBooksPlace | null };

function connectionReason(c: Connection, access: WriteAccess): string | null {
	if (c.kind !== "s3") return "Catalogs can't store books.";
	if (c.sharedBy) return "Shared with you, read only.";
	if (!c.connectedHere) return "Not set up on this device.";
	if (access === "read-only") return "Read only: its key can't store books.";
	if (access === "untested") return STORING_TEST_FIRST;
	return null;
}

/** A folder as the user reads it: its key prefix in the bucket, or the bucket's top. */
function folderText(folder: string): string {
	return folder === "" ? "Top folder" : folder;
}

function placeText(place: NewBooksPlace, connections: readonly Connection[]): string {
	if (place.kind === "device") return "This device";
	if (place.kind === "cloud") return "Lesefluss cloud";
	const label = connections.find((c) => c.id === place.connectionId)?.label ?? "Your storage";
	return `${label} · ${folderText(place.folder)}`;
}

/**
 * "New books go to" (LESE-397.5): where a book imported from a file on this
 * device is stored once imported. Kept on this device only.
 */
export function NewBooksPlaceRow({
	connections,
	isSignedIn,
	serverMovesPlaces,
}: {
	connections: readonly Connection[];
	isSignedIn: boolean;
	serverMovesPlaces: boolean;
}) {
	const chosen = useNewBooksPlace();
	// Read per render: a storing test or a removed connection changes what holds.
	const place = effectivePlace(chosen, { connections, isSignedIn });
	const [isOpen, setIsOpen] = useState(false);
	const fellBack = chosen.kind !== "device" && place.kind === "device";
	const subtitle = fellBack
		? `This device. ${chosen.kind === "cloud" ? "Sign in to use Lesefluss cloud." : "The connection you chose can't store books here any more."}`
		: `${placeText(place, connections)}. For books you import from a file on this device.`;
	return (
		<>
			<NavRow
				icon={FolderInput}
				title="New books go to"
				subtitle={subtitle}
				onClick={() => setIsOpen(true)}
			/>
			<SheetOrDialog
				open={isOpen}
				onOpenChange={setIsOpen}
				snapPoints={SNAP_POINTS}
				drawerClassName="sm:mx-auto sm:max-w-lg"
				title="New books go to"
			>
				{isOpen && (
					<PlaceChoice
						current={place}
						connections={connections}
						isSignedIn={isSignedIn}
						serverMovesPlaces={serverMovesPlaces}
						onClose={() => setIsOpen(false)}
					/>
				)}
			</SheetOrDialog>
		</>
	);
}

function PlaceChoice({
	current,
	connections,
	isSignedIn,
	serverMovesPlaces,
	onClose,
}: {
	current: NewBooksPlace;
	connections: readonly Connection[];
	isSignedIn: boolean;
	serverMovesPlaces: boolean;
	onClose: () => void;
}) {
	const groupId = useId();
	const currentId =
		current.kind === "connection" ? `connection:${current.connectionId}` : current.kind;
	const [chosenId, setChosenId] = useState(currentId);
	const [folders, setFolders] = useState<Record<string, string>>(
		current.kind === "connection" ? { [current.connectionId]: current.folder } : {},
	);
	const [pickingFor, setPickingFor] = useState<string | null>(null);
	const folderButton = useRef<HTMLButtonElement>(null);
	const backFromPicker = useRef(false);
	useEffect(() => {
		if (pickingFor || !backFromPicker.current) return;
		backFromPicker.current = false;
		folderButton.current?.focus();
	}, [pickingFor]);
	const closePicker = () => {
		backFromPicker.current = true;
		setPickingFor(null);
	};

	const options: Option[] = [
		{
			id: "device",
			title: "This device",
			sub: isSignedIn
				? "Stays here. Your other devices read its text but can't open a PDF or comic."
				: "Stays here.",
			place: { kind: "device" },
		},
		{
			id: "cloud",
			title: "Lesefluss cloud",
			sub: isSignedIn
				? "Uses your Lesefluss cloud space. Your other devices can open it."
				: "Sign in to keep files in Lesefluss cloud.",
			place: isSignedIn ? { kind: "cloud" } : null,
		},
		...connections.map((c): Option => {
			const access = writeAccess.of(c.id);
			const reason = !isSignedIn
				? "Sign in to store books in your own storage."
				: !serverMovesPlaces
					? "Your sync server can't store books in your own storage yet."
					: connectionReason(c, access);
			const folder = folders[c.id];
			return {
				id: `connection:${c.id}`,
				title: c.label,
				sub: reason ?? (folder === undefined ? "Pick a folder." : `Folder: ${folderText(folder)}`),
				place:
					!reason && canStoreBooks(c, access) && folder !== undefined
						? { kind: "connection", connectionId: c.id, folder }
						: null,
			};
		}),
	];
	const chosen = options.find((o) => o.id === chosenId);
	const chosenConnection = chosenId.startsWith("connection:")
		? connections.find((c) => `connection:${c.id}` === chosenId)
		: undefined;
	const canPickFolder =
		!!chosenConnection &&
		isSignedIn &&
		serverMovesPlaces &&
		!connectionReason(chosenConnection, writeAccess.of(chosenConnection.id));

	if (pickingFor) {
		return (
			<FolderPicker
				connectionId={pickingFor}
				onBack={closePicker}
				onPick={(folder) => {
					setFolders((all) => ({ ...all, [pickingFor]: folder }));
					setChosenId(`connection:${pickingFor}`);
					closePicker();
				}}
			/>
		);
	}

	return (
		<div className="flex min-h-0 flex-col">
			<div className="overflow-y-auto px-4 pb-2">
				<p id={groupId} className="sr-only">
					Where new books go
				</p>
				<RadioGroup
					aria-labelledby={groupId}
					value={chosenId}
					onValueChange={setChosenId}
					className="gap-0"
				>
					{options.map((option) => (
						<PlaceOption
							key={option.id}
							option={option}
							isDisabled={
								option.place === null &&
								!(option.id.startsWith("connection:") && isConnectionUsable(option.id))
							}
						/>
					))}
				</RadioGroup>
				{!isSignedIn && <SignInForPlaces onNavigate={onClose} />}
				{canPickFolder && chosenConnection && (
					<div className="border-border border-t py-3">
						<Button
							ref={folderButton}
							variant="outline"
							size="sm"
							aria-label={`${folders[chosenConnection.id] === undefined ? "Pick a folder" : "Change folder"} in ${chosenConnection.label}`}
							onClick={() => setPickingFor(chosenConnection.id)}
						>
							{folders[chosenConnection.id] === undefined ? "Pick a folder" : "Change folder"}
						</Button>
					</div>
				)}
				<p className="m-0 pt-1 text-muted-foreground text-xs">
					On this device only. A book that can't be stored there stays on this device, and its
					details say why.
				</p>
			</div>
			<div className="flex flex-col-reverse gap-2 border-border border-t px-4 pt-3 pb-4 sm:flex-row sm:justify-end">
				<Button variant="outline" onClick={onClose}>
					Cancel
				</Button>
				<Button
					disabled={!chosen?.place}
					onClick={() => {
						if (!chosen?.place) return;
						setNewBooksPlace(chosen.place);
						onClose();
					}}
				>
					Save
				</Button>
			</div>
		</div>
	);

	function isConnectionUsable(id: string): boolean {
		const c = connections.find((x) => `connection:${x.id}` === id);
		return (
			!!c && isSignedIn && serverMovesPlaces && connectionReason(c, writeAccess.of(c.id)) === null
		);
	}
}

function PlaceOption({ option, isDisabled }: { option: Option; isDisabled: boolean }) {
	const id = useId();
	const subId = useId();
	return (
		<div className="flex min-h-12 items-start gap-3 py-2">
			<RadioGroupItem
				id={id}
				value={option.id}
				disabled={isDisabled}
				aria-describedby={subId}
				className="mt-0.5"
			/>
			<div className="min-w-0 flex-1">
				<label
					htmlFor={id}
					className={cn(LIST_ROW_LABEL, "block break-words", isDisabled && "text-muted-foreground")}
				>
					{option.title}
				</label>
				<p id={subId} className={cn("m-0 break-words", LIST_ROW_SUB)}>
					{option.sub}
				</p>
			</div>
		</div>
	);
}

/** The storage browser's folders, without files: walk in, then "Use this folder". */
function FolderPicker({
	connectionId,
	onBack,
	onPick,
}: {
	connectionId: string;
	onBack: () => void;
	onPick: (folder: string) => void;
}) {
	const [trail, setTrail] = useState<{ location: string; name: string }[]>([]);
	const source = useQuery({
		queryKey: ["connector-source", connectionId],
		queryFn: () => storageSourceFor(connectionId),
		staleTime: Number.POSITIVE_INFINITY,
	});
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
				<Button
					ref={backButton}
					variant="ghost"
					size="icon"
					aria-label={trail.length > 0 ? "Up one folder" : "Back to the places"}
					onClick={() => (trail.length > 0 ? setTrail((t) => t.slice(0, -1)) : onBack())}
				>
					<ArrowLeft />
				</Button>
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
					onClick={() => location !== undefined && onPick(location)}
				>
					Use this folder
				</Button>
			</div>
		</div>
	);
}
