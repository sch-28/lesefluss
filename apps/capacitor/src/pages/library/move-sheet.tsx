import { Button } from "@lesefluss/ui/button";
import { drawerSnapPoints } from "@lesefluss/ui/drawer";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import { cn } from "@lesefluss/ui/utils";
import { useId, useState } from "react";
import { LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import type { MoveTarget } from "./move-targets";

const SNAP_POINTS = drawerSnapPoints([1]);

export function MoveSheet({
	isOpen,
	onClose,
	title,
	targets,
	onMove,
}: {
	isOpen: boolean;
	onClose: () => void;
	title: string;
	targets: readonly MoveTarget[];
	onMove: (target: MoveTarget) => void;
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
			{isOpen && <MoveChoice targets={targets} onClose={onClose} onMove={onMove} />}
		</SheetOrDialog>
	);
}

function MoveChoice({
	targets,
	onClose,
	onMove,
}: {
	targets: readonly MoveTarget[];
	onClose: () => void;
	onMove: (target: MoveTarget) => void;
}) {
	const groupId = useId();
	const [chosenId, setChosenId] = useState(() => targets.find((t) => t.isCurrent)?.id ?? "");
	const chosen = targets.find((t) => t.id === chosenId && t.move !== null);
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
			</div>
			<div className="flex flex-col-reverse gap-2 border-border border-t px-4 pt-3 pb-4 sm:flex-row sm:justify-end">
				<Button variant="outline" onClick={onClose}>
					Cancel
				</Button>
				<Button disabled={!chosen} onClick={() => chosen && onMove(chosen)}>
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
