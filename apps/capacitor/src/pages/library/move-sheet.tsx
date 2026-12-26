import { Button } from "@lesefluss/ui/button";
import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { cn } from "@lesefluss/ui/utils";
import { useEffect, useId, useRef, useState } from "react";
import { ToggleRow } from "@/components/app-shell/toggle-row";
import { FolderPicker, folderText } from "@/components/connectors/folder-picker";
import { SignInForPlaces } from "@/components/connectors/sign-in-for-places";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import type { MoveTarget } from "./move-targets";

/**
 * The connection the book's file is in now, when a move can take the old file
 * out of it: `canRemove` when its key may delete files there and it is set up
 * here; `why` says otherwise.
 */
export type OldPlace = { label: string; canRemove: boolean; why: string };

export type MoveChoiceOptions = {
	removeOld: boolean;
	/** Into a connection: the folder picked there, its top folder when absent. */
	folder?: string;
	removeDeviceCopy: boolean;
};

const connectionOf = (target: MoveTarget | undefined) =>
	target?.move === "to-connection" ? target.id.slice("connection:".length) : null;

const SNAP_POINTS = drawerSnapPoints([1]);

export function MoveSheet({
	isOpen,
	onClose,
	title,
	targets,
	oldPlace = null,
	hasFileHere,
	isSignedIn,
	onMove,
}: {
	isOpen: boolean;
	onClose: () => void;
	title: string;
	targets: readonly MoveTarget[];
	oldPlace?: OldPlace | null;
	hasFileHere: boolean;
	isSignedIn: boolean;
	onMove: (target: MoveTarget, options: MoveChoiceOptions) => void;
}) {
	return (
		<SheetOrDialog
			open={isOpen}
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			snapPoints={SNAP_POINTS}
			drawerClassName="sm:mx-auto sm:max-w-lg"
			title={`Move "${title}"`}
		>
			{/* Mounted per opening, so the choice starts on the current place each time. */}
			{isOpen && (
				<MoveChoice
					targets={targets}
					oldPlace={oldPlace}
					hasFileHere={hasFileHere}
					isSignedIn={isSignedIn}
					onClose={onClose}
					onMove={onMove}
				/>
			)}
		</SheetOrDialog>
	);
}

function MoveChoice({
	targets,
	oldPlace,
	hasFileHere,
	isSignedIn,
	onClose,
	onMove,
}: {
	targets: readonly MoveTarget[];
	oldPlace: OldPlace | null;
	hasFileHere: boolean;
	isSignedIn: boolean;
	onClose: () => void;
	onMove: (target: MoveTarget, options: MoveChoiceOptions) => void;
}) {
	const groupId = useId();
	const [chosenId, setChosenId] = useState(() => targets.find((t) => t.isCurrent)?.id ?? "");
	const [removeOld, setRemoveOld] = useState(false);
	// A file fetched only for the move would otherwise stay here unasked.
	const [removeDeviceCopy, setRemoveDeviceCopy] = useState(!hasFileHere);
	const [folders, setFolders] = useState<Record<string, string>>({});
	const [isPicking, setIsPicking] = useState(false);
	const folderButton = useRef<HTMLButtonElement>(null);
	const backFromPicker = useRef(false);
	useEffect(() => {
		if (isPicking || !backFromPicker.current) return;
		backFromPicker.current = false;
		folderButton.current?.focus();
	}, [isPicking]);
	const closePicker = () => {
		backFromPicker.current = true;
		setIsPicking(false);
	};
	const chosen = targets.find((t) => t.id === chosenId && t.move !== null);
	const connectionId = chosen && !chosen.isCurrent ? connectionOf(chosen) : null;
	const folder = connectionId === null ? undefined : folders[connectionId];

	if (isPicking && connectionId !== null) {
		return (
			<FolderPicker
				connectionId={connectionId}
				onBack={closePicker}
				onPick={(picked) => {
					setFolders((all) => ({ ...all, [connectionId]: picked }));
					closePicker();
				}}
			/>
		);
	}

	return (
		<div className="flex min-h-0 flex-col">
			<div className="overflow-y-auto px-4 pb-2">
				<p id={groupId} className="sr-only">
					Where the file goes
				</p>
				<RadioGroup
					aria-labelledby={groupId}
					value={chosenId}
					onValueChange={setChosenId}
					className="gap-0"
				>
					{targets.map((target) => (
						<MoveOption key={target.id} target={target} />
					))}
				</RadioGroup>
				{!isSignedIn && <SignInForPlaces onNavigate={onClose} />}
				{connectionId !== null && chosen && (
					<div className="border-border border-t">
						<div className="flex min-h-12 items-center justify-between gap-3 py-2">
							<p className={cn(LIST_ROW_SUB, "m-0 min-w-0 break-words")}>
								Folder: {folderText(folder ?? "")}
							</p>
							<Button
								ref={folderButton}
								variant="outline"
								size="sm"
								className="shrink-0"
								aria-label={`Change folder in ${chosen.title}`}
								onClick={() => setIsPicking(true)}
							>
								Change folder
							</Button>
						</div>
						<ToggleRow
							title="Remove the copy on this device"
							subtitle={
								hasFileHere
									? "Only once the move is done. Off: this device keeps its copy."
									: "The file is downloaded for the move. Off: this device keeps it."
							}
							checked={removeDeviceCopy}
							onCheckedChange={setRemoveDeviceCopy}
						/>
					</div>
				)}
				{oldPlace && chosen && !chosen.isCurrent && (
					<div className="border-border border-t">
						<ToggleRow
							title={`Remove it from ${oldPlace.label}`}
							subtitle={
								oldPlace.canRemove
									? "Only once the move is done. Off: the old file stays there."
									: oldPlace.why
							}
							checked={oldPlace.canRemove && removeOld}
							disabled={!oldPlace.canRemove}
							onCheckedChange={setRemoveOld}
						/>
					</div>
				)}
			</div>
			<div className="flex flex-col-reverse gap-2 border-border border-t px-4 pt-3 pb-4 sm:flex-row sm:justify-end">
				<Button variant="outline" onClick={onClose}>
					Cancel
				</Button>
				<Button
					disabled={!chosen}
					onClick={() =>
						chosen &&
						onMove(chosen, {
							removeOld: !!oldPlace?.canRemove && removeOld,
							...(folder !== undefined && { folder }),
							removeDeviceCopy: connectionId !== null && removeDeviceCopy,
						})
					}
				>
					Move
				</Button>
			</div>
		</div>
	);
}

function MoveOption({ target }: { target: MoveTarget }) {
	const id = useId();
	const subId = useId();
	const isDisabled = !target.isCurrent && target.move === null;
	return (
		<div className="flex min-h-12 items-start gap-3 py-2">
			<RadioGroupItem
				id={id}
				value={target.id}
				disabled={isDisabled}
				aria-describedby={subId}
				className="mt-0.5"
			/>
			<div className="min-w-0 flex-1">
				<label
					htmlFor={id}
					className={cn(LIST_ROW_LABEL, "block break-words", isDisabled && "text-muted-foreground")}
				>
					{target.title}
				</label>
				<p
					id={subId}
					className={cn("m-0", target.isWarning ? "text-destructive text-xs" : LIST_ROW_SUB)}
				>
					{target.sub}
				</p>
			</div>
		</div>
	);
}
