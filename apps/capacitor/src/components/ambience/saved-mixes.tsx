import {
	type AmbienceMix,
	ambienceLayers,
	cleanMixName,
	SAVED_MIX_LIMIT,
	SAVED_MIX_NAME_MAX,
} from "@lesefluss/core";
import { CHIP_BASE, CHIP_SELECTED, FilterChip } from "@lesefluss/ui/filter-chip";
import { cn } from "@lesefluss/ui/utils";
import { MoreHorizontal, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { queryHooks } from "@/services/db/hooks";
import type { SavedMix } from "@/services/db/queries/saved-mixes";
import { log } from "@/utils/log";
import { uniqueName } from "@/utils/unique-name";
import { ActionSheet } from "../action-sheet";
import { NameDialog } from "../name-dialog";
import { toast } from "../toast";
import { isSameMix, STARTER_MIXES, suggestedMixName } from "./sounds";
import type { AmbienceMixer } from "./use-ambience-mix";

const LIMIT_MESSAGE = `You have ${SAVED_MIX_LIMIT} saved mixes. Delete one to save another.`;

function nameProblem(raw: string): string | null {
	const { length } = cleanMixName(raw);
	if (length === 0) return "Enter a name.";
	if (length > SAVED_MIX_NAME_MAX)
		return `Use at most ${SAVED_MIX_NAME_MAX} characters. This name has ${length}.`;
	return null;
}

type Naming = {
	title: string;
	confirmLabel: string;
	initialName: string;
	renamed: SavedMix | null;
};

/** The user's own mixes, and saving, renaming, updating and deleting them. */
export function useSavedMixActions(mixer: AmbienceMixer) {
	const { data: savedMixes = [], isPending, isSuccess } = queryHooks.useSavedMixes();
	const { add, rename, update, setDeleted } = queryHooks.useSavedMixMutations();
	const [naming, setNaming] = useState<Naming | null>(null);
	const [isNaming, setIsNaming] = useState(false);
	const [newestId, setNewestId] = useState<string | null>(null);
	const isFull = savedMixes.length >= SAVED_MIX_LIMIT;
	const isFullRef = useRef(isFull);
	isFullRef.current = isFull;

	const freeName = (name: string, exceptId?: string) => {
		const others = savedMixes.filter(({ id }) => id !== exceptId);
		const taken = [...STARTER_MIXES, ...others].map((mix) => mix.name);
		return uniqueName(cleanMixName(name), taken, SAVED_MIX_NAME_MAX);
	};
	const nameHint = (raw: string) => {
		const name = cleanMixName(raw);
		const isFree = freeName(name, naming?.renamed?.id) === name;
		return isFree ? null : "This name is taken, so a number is added.";
	};
	const askName = (next: Naming) => {
		setNaming(next);
		setIsNaming(true);
	};

	const startSaving = () => {
		if (isFull) return toast.error(LIMIT_MESSAGE);
		askName({
			title: "Save mix",
			confirmLabel: "Save",
			initialName: freeName(suggestedMixName(mixer.layers)),
			renamed: null,
		});
	};
	const startRenaming = (mix: SavedMix) =>
		askName({ title: "Rename mix", confirmLabel: "Rename", initialName: mix.name, renamed: mix });

	const submitName = async (name: string) => {
		const renamed = naming?.renamed;
		try {
			if (renamed) {
				await rename.mutateAsync({ id: renamed.id, name: freeName(name, renamed.id) });
				return;
			}
			if (isFullRef.current) return toast.error(LIMIT_MESSAGE);
			const id = crypto.randomUUID();
			await add.mutateAsync({ id, name: freeName(name), mix: mixer.mix });
			setNewestId(id);
		} catch (err) {
			log.warn("ambience", "saving a mix failed:", err);
			toast.error(renamed ? "The mix could not be renamed." : "The mix could not be saved.");
		}
	};

	const replaceSounds = async (id: string, mix: AmbienceMix) => {
		try {
			await update.mutateAsync({ id, mix });
			return true;
		} catch (err) {
			log.warn("ambience", "updating a mix failed:", err);
			toast.error("The mix could not be updated.");
			return false;
		}
	};
	const updateSounds = async (saved: SavedMix) => {
		if (!(await replaceSounds(saved.id, mixer.mix))) return;
		toast.success(`Updated "${saved.name}"`, {
			action: { label: "Undo", onClick: () => void replaceSounds(saved.id, saved.mix) },
		});
	};

	const restore = async (id: string) => {
		if (isFullRef.current) return toast.error(LIMIT_MESSAGE);
		try {
			await setDeleted.mutateAsync({ id, deleted: false });
		} catch (err) {
			log.warn("ambience", "restoring a mix failed:", err);
			toast.error("The mix could not be restored.");
		}
	};
	const remove = async (mix: SavedMix) => {
		try {
			await setDeleted.mutateAsync({ id: mix.id, deleted: true });
		} catch (err) {
			log.warn("ambience", "deleting a mix failed:", err);
			return toast.error("The mix could not be deleted.");
		}
		toast.success(`Deleted "${mix.name}"`, {
			action: { label: "Undo", onClick: () => void restore(mix.id) },
		});
	};

	return {
		savedMixes,
		isPending,
		newestId,
		canSave: isSuccess && mixer.layers.length > 0,
		startSaving,
		startRenaming,
		updateSounds,
		remove,
		dialog: naming && (
			<NameDialog
				open={isNaming}
				onOpenChange={setIsNaming}
				title={naming.title}
				confirmLabel={naming.confirmLabel}
				initialName={naming.initialName}
				fieldLabel="Mix name"
				maxLength={SAVED_MIX_NAME_MAX}
				problemOf={nameProblem}
				hintOf={nameHint}
				onSubmit={(name) => void submitName(name)}
			/>
		),
	};
}

type SavedMixActions = ReturnType<typeof useSavedMixActions>;

const scrollToChip = (el: HTMLElement | null) =>
	el?.scrollIntoView({ block: "nearest", inline: "nearest" });

/** A saved mix's chip: its name applies it, sounds and volume; ⋯ renames, updates or deletes it. */
export function SavedMixChip({
	saved,
	current,
	onApply,
	actions,
}: {
	saved: SavedMix;
	current: AmbienceMix;
	onApply: () => void;
	actions: SavedMixActions;
}) {
	const [isMenuOpen, setMenuOpen] = useState(false);
	const isCurrent = isSameMix(saved.mix, current);
	const canUpdate = !isCurrent && ambienceLayers(current).length > 0;
	return (
		<div
			ref={actions.newestId === saved.id ? scrollToChip : undefined}
			className="flex shrink-0 scroll-mx-4 items-center"
		>
			<FilterChip
				selected={isCurrent}
				title={saved.name}
				className="max-w-56 rounded-r-none pr-2"
				onClick={onApply}
			>
				<span className="truncate">{saved.name}</span>
			</FilterChip>
			<button
				type="button"
				aria-haspopup="menu"
				className={cn(
					CHIP_BASE,
					isCurrent && CHIP_SELECTED,
					// Positioned, or the row could not clip the hidden name and the page would scroll sideways.
					"relative -ml-px w-11 justify-center rounded-l-none border-l px-0",
					isCurrent ? "border-primary/20" : "border-border",
				)}
				onClick={() => setMenuOpen(true)}
			>
				<MoreHorizontal aria-hidden />
				{/* Android names a menu button by its text and drops aria-label. */}
				<span className="sr-only">More for {saved.name}</span>
			</button>
			<ActionSheet
				open={isMenuOpen}
				onOpenChange={setMenuOpen}
				title={saved.name}
				items={[
					{ label: "Rename", icon: Pencil, onSelect: () => actions.startRenaming(saved) },
					...(canUpdate
						? [
								{
									label: "Update with current sounds",
									icon: RefreshCw,
									onSelect: () => void actions.updateSounds(saved),
								},
							]
						: []),
					{
						label: "Delete",
						icon: Trash2,
						destructive: true,
						onSelect: () => void actions.remove(saved),
					},
				]}
			/>
		</div>
	);
}
