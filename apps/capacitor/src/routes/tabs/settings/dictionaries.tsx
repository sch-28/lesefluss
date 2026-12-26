import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { Switch } from "@lesefluss/ui/switch";
import { cn } from "@lesefluss/ui/utils";
import { createFileRoute } from "@tanstack/react-router";
import {
	ArrowDown,
	ArrowUp,
	BookA,
	GripVertical,
	MoreHorizontal,
	Plus,
	Trash2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ActionSheet } from "@/components/action-sheet";
import { PageHeader } from "@/components/app-shell/page-header";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LanguagePicker } from "@/components/language-picker";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { ReservedCard } from "@/components/reserved-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { useMediaQuery } from "@/hooks/use-media-query";
import { dropIndex } from "@/pages/library/ordered-collection";
import { queryHooks } from "@/services/db/hooks";
import type { DictionaryRow } from "@/services/db/schema";
import { addDictionary } from "@/services/dictionaries";
import type { DictionaryImportState } from "@/services/dictionaries/import-state";
import { type LookupSource, moveSource, serializeOrder } from "@/services/dictionaries/order";
import { formatBytes } from "@/utils/format-bytes";
import { formatCompactCount } from "@/utils/format-number";
import { IS_WEB } from "@/utils/platform";

export const Route = createFileRoute("/tabs/settings/dictionaries")({
	component: DictionariesSettings,
});

/** Android's picker greys out extensions it has no type for, so the app offers every file there. */
const ACCEPT = IS_WEB
	? ".ifo,.idx,.syn,.dict,.dz,.gz,.zip,.tar,.tgz,.bz2,.tbz2,.xz,.7z,.rar"
	: undefined;

function DictionariesSettings() {
	const sources = queryHooks.useLookupSources();
	const importing = queryHooks.useDictionaryImport();
	const input = useRef<HTMLInputElement>(null);
	const hasImported = sources?.some((s) => s.kind === "imported") ?? false;

	const add = async (files: File[]) => {
		const result = await addDictionary(files);
		if (result.ok) toast.success(`Added "${result.name}"`);
		else if (!result.cancelled) toast.error(result.message);
	};

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Dictionaries" icon={BookA} />
			<PageBody width="text">
				<SettingsSection
					title="Lookup order"
					hint="A lookup shows the dictionaries in this order, those in the book's language first. They stay on this device and are not synced."
				>
					{importing.status === "running" && <ImportRow state={importing} />}
					<ReservedCard isPending={sources === undefined} height="8rem">
						{sources && <SourceList sources={sources} />}
					</ReservedCard>
					{sources && !hasImported && importing.status !== "running" && (
						<p className={`${LIST_ROW} ${LIST_ROW_SUB}`} data-testid="dictionaries-empty">
							No dictionaries yet. Add the .ifo, .idx and .dict files of a StarDict dictionary
							together, or one .zip or .tar.gz that holds them.
						</p>
					)}
				</SettingsSection>

				<div className="px-4 pt-4">
					<input
						ref={input}
						type="file"
						multiple
						accept={ACCEPT}
						className="hidden"
						data-testid="dictionary-add-file"
						onChange={(e) => {
							const files = Array.from(e.target.files ?? []);
							e.target.value = "";
							if (files.length > 0) void add(files);
						}}
					/>
					<Button
						onClick={() => input.current?.click()}
						disabled={importing.status === "running"}
						data-testid="dictionary-add"
					>
						<Plus aria-hidden />
						Add dictionary
					</Button>
				</div>
			</PageBody>
		</div>
	);
}

type DropTarget = { index: number; after: boolean };

function SourceList({ sources: stored }: { sources: LookupSource[] }) {
	const saveSettings = queryHooks.useSaveSettings();
	const update = queryHooks.useUpdateDictionary();
	const remove = queryHooks.useRemoveDictionary();
	// Native drag needs a mouse; touch and screen readers move through the row menu.
	const isFinePointer = useMediaQuery("(hover: hover) and (pointer: fine)");
	// The new order shows at once; the settings refetch after the write replaces it.
	const [optimistic, setOptimistic] = useState<LookupSource[] | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new stored order is the reset trigger
	useEffect(() => setOptimistic(null), [stored]);
	const sources = optimistic ?? stored;
	const canDrag = isFinePointer && sources.length > 1;

	const [menuFor, setMenuFor] = useState<string | null>(null);
	// The dictionary stays set after the confirm closes, so its text holds through the exit.
	const [removing, setRemoving] = useState<DictionaryRow | null>(null);
	const [confirmOpen, setConfirmOpen] = useState(false);
	const [dragFrom, setDragFrom] = useState<number | null>(null);
	const [dropAt, setDropAt] = useState<DropTarget | null>(null);

	const move = (id: string, to: number) => {
		const next = moveSource(sources, id, to);
		if (serializeOrder(next) === serializeOrder(sources)) return;
		setOptimistic(next);
		saveSettings.mutate(
			{ dictionaryOrder: serializeOrder(next) },
			{ onError: () => setOptimistic(null) },
		);
	};

	const setEnabled = (source: LookupSource, enabled: boolean) => {
		if (source.kind === "wiktionary") saveSettings.mutate({ wiktionaryEnabled: enabled });
		else update.mutate({ id: source.id, patch: { enabled } });
	};

	const endDrag = () => {
		setDragFrom(null);
		setDropAt(null);
	};

	const menuIndex = sources.findIndex((s) => s.id === menuFor);
	const menuSource = sources[menuIndex];

	return (
		<>
			{sources.map((source, index) => {
				const edge = dropAt?.index === index ? (dropAt.after ? "after" : "before") : null;
				return (
					<div
						key={source.id}
						className={cn(
							LIST_ROW,
							dragFrom === index && "opacity-40",
							edge === "before" && "shadow-[inset_0_2px_0_0_var(--color-primary)]",
							edge === "after" && "shadow-[inset_0_-2px_0_0_var(--color-primary)]",
						)}
						data-testid="dictionary-row"
						data-source={source.id}
						draggable={canDrag}
						onDragStart={canDrag ? () => setDragFrom(index) : undefined}
						onDragOver={
							canDrag
								? (e) => {
										if (dragFrom === null) return;
										e.preventDefault();
										const box = e.currentTarget.getBoundingClientRect();
										const after = e.clientY > box.top + box.height / 2;
										if (dropAt?.index !== index || dropAt.after !== after)
											setDropAt({ index, after });
									}
								: undefined
						}
						onDrop={
							canDrag
								? (e) => {
										e.preventDefault();
										const from = dragFrom;
										const dragged = from === null ? undefined : sources[from];
										if (from !== null && dragged && dropAt)
											move(dragged.id, dropIndex(from, dropAt.index, dropAt.after));
										endDrag();
									}
								: undefined
						}
						onDragEnd={canDrag ? endDrag : undefined}
					>
						{canDrag && (
							<GripVertical aria-hidden className="shrink-0 cursor-grab text-muted-foreground" />
						)}
						{source.kind === "wiktionary" ? (
							<span className="flex min-w-0 flex-1 flex-col">
								<span className={LIST_ROW_LABEL}>Wiktionary</span>
								<span className={LIST_ROW_SUB}>Online, in the book's language</span>
							</span>
						) : (
							<span className="flex min-w-0 flex-1 flex-col gap-1">
								<span className="flex min-w-0 flex-col">
									<span className={`${LIST_ROW_LABEL} truncate`}>{source.dictionary.name}</span>
									<span className={LIST_ROW_SUB}>
										{formatCompactCount(source.dictionary.wordCount)} words ·{" "}
										{formatBytes(source.dictionary.bytes)}
									</span>
								</span>
								<LanguagePicker
									value={source.dictionary.sourceLang}
									onChange={(sourceLang) => update.mutate({ id: source.id, patch: { sourceLang } })}
									noneLabel={ANY_LANGUAGE}
									hint="Looked up first in books of this language"
									aria-label={`Language of ${source.dictionary.name}`}
									className="max-w-56"
								/>
							</span>
						)}
						<Switch
							checked={source.enabled}
							onCheckedChange={(enabled) => setEnabled(source, enabled)}
							aria-label={`Use ${sourceName(source)}`}
						/>
						{/* Alone in the list, Wiktionary has nothing to move and cannot be removed. */}
						{sources.length > 1 || source.kind === "imported" ? (
							<Button
								variant="ghost"
								size="icon"
								aria-label={`More for ${sourceName(source)}`}
								onClick={() => setMenuFor(source.id)}
							>
								<MoreHorizontal />
							</Button>
						) : (
							<span aria-hidden className="size-8 shrink-0" />
						)}
					</div>
				);
			})}

			<ActionSheet
				open={!!menuSource}
				onOpenChange={(open) => {
					if (!open) setMenuFor(null);
				}}
				title={menuSource ? sourceName(menuSource) : undefined}
				items={[
					{
						label: "Move up",
						icon: ArrowUp,
						disabled: menuIndex <= 0,
						onSelect: () => menuSource && move(menuSource.id, menuIndex - 1),
					},
					{
						label: "Move down",
						icon: ArrowDown,
						disabled: menuIndex < 0 || menuIndex >= sources.length - 1,
						onSelect: () => menuSource && move(menuSource.id, menuIndex + 1),
					},
					...(menuSource?.kind === "imported"
						? [
								{
									label: "Remove",
									icon: Trash2,
									destructive: true,
									onSelect: () => {
										setRemoving(menuSource.dictionary);
										setConfirmOpen(true);
									},
								},
							]
						: []),
				]}
			/>

			<ConfirmDialog
				open={confirmOpen}
				onOpenChange={setConfirmOpen}
				title={`Remove "${removing?.name ?? ""}"?`}
				description={`Its files and word list are deleted from this device, freeing ${formatBytes(removing?.bytes ?? 0)}. To use it again, add it again.`}
				confirmLabel="Remove"
				destructive
				onConfirm={() => {
					const dictionary = removing;
					if (!dictionary) return;
					remove.mutate(dictionary.id, {
						onSuccess: () => toast.success(`Removed "${dictionary.name}"`),
						onError: () => toast.error("The dictionary could not be removed."),
					});
				}}
			/>
		</>
	);
}

const ANY_LANGUAGE = "Any language";

const sourceName = (source: LookupSource) =>
	source.kind === "wiktionary" ? "Wiktionary" : source.dictionary.name;

const PHASE_LABEL = { copying: "Copying", words: "Adding words" } as const;

function ImportRow({ state }: { state: Extract<DictionaryImportState, { status: "running" }> }) {
	const percent = Math.round((state.progress?.fraction ?? 0) * 100);
	const phase = state.progress ? PHASE_LABEL[state.progress.phase] : "Reading";
	return (
		<div className={LIST_ROW} role="status" data-testid="dictionary-importing">
			<span className="flex min-w-0 flex-1 flex-col gap-2">
				<span className={`${LIST_ROW_LABEL} truncate`}>{state.label}</span>
				<span className={LIST_ROW_SUB}>
					{state.cancelling ? "Cancelling…" : `${phase}… ${percent}%`}
				</span>
				<Progress value={percent} aria-label="Dictionary import progress" />
			</span>
			<Button
				variant="outline"
				size="sm"
				onClick={state.cancel}
				disabled={state.cancelling}
				data-testid="dictionary-cancel"
			>
				Cancel
			</Button>
		</div>
	);
}
