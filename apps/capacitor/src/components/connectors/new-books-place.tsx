import { Button } from "@lesefluss/ui/button";
import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { cn } from "@lesefluss/ui/utils";
import { FolderInput } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { ReservedCard } from "@/components/reserved-card";
import { NavRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import { useSyncContext } from "@/contexts/sync-context";
import type { Connection } from "@/services/connectors/connections";
import {
	canStoreBooks,
	STORING_TEST_FIRST,
	type WriteAccess,
	writeAccess,
} from "@/services/connectors/write-access";
import { queryHooks } from "@/services/db/hooks";
import { useServerMovesPlaces } from "@/services/db/hooks/use-server-moves-places";
import {
	effectivePlace,
	type NewBooksPlace,
	setNewBooksPlace,
	startFolderIn,
	useNewBooksPlace,
} from "@/services/files/default-place";
import { CONNECTION_ROW_HEIGHT } from "./connection-row";
import { FolderChoiceRow, FolderPicker, folderText, useConnectionRoot } from "./folder-picker";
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

function placeText(place: NewBooksPlace, connections: readonly Connection[], root: string): string {
	if (place.kind === "device") return "This device";
	if (place.kind === "cloud") return "Lesefluss cloud";
	const label = connections.find((c) => c.id === place.connectionId)?.label ?? "Your storage";
	return `${label} · ${folderText(place.folder, root)}`;
}

/** The "New books" section, on Your storage and on Lesefluss cloud (D11). */
export function NewBooksPlaceSection() {
	const { data: settings } = queryHooks.useSettings();
	const { data: connections } = queryHooks.useConnections();
	const { isLoggedIn } = useSyncContext();
	const serverMovesPlaces = useServerMovesPlaces();
	const usesOwnStorage = settings?.useOwnStorage ?? false;
	return (
		<SettingsSection title="New books">
			<ReservedCard isPending={connections === undefined} height={CONNECTION_ROW_HEIGHT}>
				{connections && (
					<NewBooksPlaceRow
						connections={usesOwnStorage ? connections : []}
						isSignedIn={isLoggedIn}
						serverMovesPlaces={serverMovesPlaces}
					/>
				)}
			</ReservedCard>
		</SettingsSection>
	);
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
	const root = useConnectionRoot(place.kind === "connection" ? place.connectionId : null);
	const subtitle = fellBack
		? `This device. ${chosen.kind === "cloud" ? "Sign in to use Lesefluss cloud." : "The connection you chose can't store books here any more."}`
		: `${placeText(place, connections, root)}. For books you import from a file on this device.`;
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
						stored={chosen}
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
	stored,
	connections,
	isSignedIn,
	serverMovesPlaces,
	onClose,
}: {
	current: NewBooksPlace;
	/** The saved choice, which `current` may stand in for while it cannot be used. */
	stored: NewBooksPlace;
	connections: readonly Connection[];
	isSignedIn: boolean;
	serverMovesPlaces: boolean;
	onClose: () => void;
}) {
	const groupId = useId();
	const currentId =
		current.kind === "connection" ? `connection:${current.connectionId}` : current.kind;
	const [chosenId, setChosenId] = useState(currentId);
	const [folders, setFolders] = useState<Record<string, string>>({});
	const folderIn = (connectionId: string) =>
		folders[connectionId] ?? startFolderIn(current, connectionId);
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
				? "Text books, such as EPUBs, still sync to your other devices, with their file while there is space. Comics and scanned PDFs stay here."
				: "Stays here.",
			place: { kind: "device" },
		},
		{
			id: "cloud",
			title: "Lesefluss cloud",
			// Signed out, the sign-in line below the places says it once (L-20).
			sub: isSignedIn ? "Uses your Lesefluss cloud space. Your other devices can open it." : "",
			place: isSignedIn ? { kind: "cloud" } : null,
		},
		...connections.map((c): Option => {
			const access = writeAccess.of(c.id);
			const reason = !isSignedIn
				? ""
				: !serverMovesPlaces
					? "Your sync server can't store books in your own storage yet."
					: connectionReason(c, access);
			return {
				id: `connection:${c.id}`,
				title: c.label,
				sub: reason ?? "Your devices with this connection can open them from there.",
				place:
					reason === null && canStoreBooks(c, access)
						? { kind: "connection", connectionId: c.id, folder: folderIn(c.id) }
						: null,
			};
		}),
	];
	const chosen = options.find((o) => o.id === chosenId);
	const isUnchanged = !!chosen?.place && samePlace(chosen.place, stored);
	const chosenConnection = chosenId.startsWith("connection:")
		? connections.find((c) => `connection:${c.id}` === chosenId)
		: undefined;
	const canPickFolder = !!chosenConnection && chosen?.place?.kind === "connection";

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
						<PlaceOption key={option.id} option={option} isDisabled={option.place === null} />
					))}
				</RadioGroup>
				{!isSignedIn && <SignInForPlaces onNavigate={onClose} />}
				{canPickFolder && chosenConnection && (
					<div className="border-border border-t">
						<FolderChoiceRow
							connectionId={chosenConnection.id}
							folder={folderIn(chosenConnection.id)}
							connectionLabel={chosenConnection.label}
							onChange={() => setPickingFor(chosenConnection.id)}
							buttonRef={folderButton}
						/>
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
					disabled={!chosen?.place || isUnchanged}
					onClick={() => {
						if (!chosen?.place || isUnchanged) return;
						setNewBooksPlace(chosen.place);
						onClose();
					}}
				>
					Save
				</Button>
			</div>
		</div>
	);
}

function samePlace(a: NewBooksPlace, b: NewBooksPlace): boolean {
	if (a.kind === "connection" && b.kind === "connection")
		return a.connectionId === b.connectionId && a.folder === b.folder;
	return a.kind === b.kind;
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
				aria-describedby={option.sub ? subId : undefined}
				className="mt-0.5"
			/>
			<div className="min-w-0 flex-1">
				<label
					htmlFor={id}
					className={cn(LIST_ROW_LABEL, "block break-words", isDisabled && "text-muted-foreground")}
				>
					{option.title}
				</label>
				{option.sub && (
					<p id={subId} className={cn("m-0 break-words", LIST_ROW_SUB)}>
						{option.sub}
					</p>
				)}
			</div>
		</div>
	);
}
