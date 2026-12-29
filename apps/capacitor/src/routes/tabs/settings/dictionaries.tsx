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
import { LanguagePicker } from "@/components/language-picker";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { ReservedCard } from "@/components/reserved-card";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { useMediaQuery } from "@/hooks/use-media-query";
import { dropIndex } from "@/pages/library/ordered-collection";
import { queryHooks } from "@/services/db/hooks";
import { addDictionary, REMOVE_UNDO_MS } from "@/services/dictionaries";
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
		// One id, so the success replaces a refusal from the pick before.
		if (result.ok) toast.success(`Added "${result.name}"`, { id: ADD_TOAST_ID });
		else if (!result.cancelled) toast.error(result.message, { id: ADD_TOAST_ID });
	};

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Dictionaries" icon={BookA} />
			<PageBody width="text">
				<SettingsSection
					title="Lookup order"
					hint="A lookup shows the dictionaries in this order, those in the book's language first, and Wikipedia last. They stay on this device and are not synced."
				>
					<ReservedCard
						isPending={sources === undefined}
						shape={
							<div className="divide-y divide-border">
								<SourceList sources={DEFAULT_SOURCES} importing={null} />
							</div>
						}
					>
						{sources && (
							<SourceList
								sources={sources}
								importing={importing.status === "running" ? importing : null}
							/>
						)}
					</ReservedCard>
					{!hasImported && importing.status !== "running" && (
						<p
							className={cn(LIST_ROW, LIST_ROW_SUB, !sources && "invisible")}
							data-testid="dictionaries-empty"
						>
							No offline dictionaries yet. They look words up without a connection. Free StarDict
							dictionaries are on the web: pick their .ifo, .idx and .dict files together, or the
							one .zip or .tar.gz they come in.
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

/** The list without imported dictionaries, whose height holds the place while it loads. */
const DEFAULT_SOURCES: LookupSource[] = [{ kind: "wiktionary", id: "wiktionary", enabled: true }];

type DropTarget = { index: number; after: boolean };

const ADD_TOAST_ID = "dictionary-add";

/** Before a row's text when the rows have a grip, so text lines up in every row. */
const GripSpace = () => <span aria-hidden className="size-5 shrink-0" />;

const DROP_LINE = "relative before:absolute before:inset-x-0 before:h-0.5 before:bg-primary";

function SourceList({
	sources: stored,
	importing,
}: {
	sources: LookupSource[];
	importing: Extract<DictionaryImportState, { status: "running" }> | null;
}) {
	const { data: settings } = queryHooks.useSettings();
	const saveSettings = queryHooks.useSaveSettings();
	const update = queryHooks.useUpdateDictionary();
	const remove = queryHooks.useRemoveDictionary();
	const restore = queryHooks.useRestoreDictionary();
	// Native drag needs a mouse; touch and screen readers move through the row menu.
	const isFinePointer = useMediaQuery("(hover: hover) and (pointer: fine)");
	// The new order shows at once; the settings refetch after the write replaces it.
	const [optimistic, setOptimistic] = useState<LookupSource[] | null>(null);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new stored order is the reset trigger
	useEffect(() => setOptimistic(null), [stored]);
	const sources = optimistic ?? stored;
	const canDrag = isFinePointer && sources.length > 1;

	const [menuFor, setMenuFor] = useState<string | null>(null);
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

	const removeWithUndo = (id: string, name: string) =>
		remove.mutate(id, {
			onSuccess: () =>
				toast.success(`Removed "${name}"`, {
					duration: REMOVE_UNDO_MS,
					countdown: true,
					action: {
						label: "Undo",
						onClick: () =>
							restore.mutate(id, {
								onSuccess: (restored) => {
									if (!restored) toast.error(`"${name}" is already removed.`);
								},
								onError: () => toast.error(`"${name}" could not be brought back.`),
							}),
					},
				}),
			onError: () => toast.error("The dictionary could not be removed."),
		});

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
							edge && DROP_LINE,
							edge === "before" && "before:top-0",
							edge === "after" && "before:bottom-0",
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
						{/* The language picker gets a line of its own, so a large text size never squeezes the name. */}
						<span className="flex min-w-0 flex-1 flex-col gap-2">
							{/* Below 10rem for the name, the controls take a line of their own instead of squeezing it. */}
							<span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
								{source.kind === "wiktionary" ? (
									<span className="flex min-w-0 flex-1 basis-40 flex-col">
										<span className={LIST_ROW_LABEL}>Wiktionary</span>
										<span className={LIST_ROW_SUB}>Online, in the book's language</span>
									</span>
								) : (
									<span className="flex min-w-0 flex-1 basis-40 flex-col">
										<span className={`${LIST_ROW_LABEL} break-words`}>
											{source.dictionary.name}
										</span>
										<span className={LIST_ROW_SUB}>
											{formatCompactCount(source.dictionary.wordCount)} words ·{" "}
											{formatBytes(source.dictionary.bytes)}
										</span>
									</span>
								)}
								<span className="ms-auto flex shrink-0 items-center gap-3">
									<Switch
										className="shrink-0"
										checked={source.enabled}
										onCheckedChange={(enabled) => setEnabled(source, enabled)}
										aria-label={`Use ${sourceName(source)}`}
									/>
									{/* Alone in the list, Wiktionary has nothing to move and cannot be removed. */}
									{sources.length > 1 || source.kind === "imported" ? (
										<Button
											variant="ghost"
											size="icon"
											className="shrink-0"
											aria-label={`More for ${sourceName(source)}`}
											onClick={() => setMenuFor(source.id)}
										>
											<MoreHorizontal />
										</Button>
									) : (
										<span aria-hidden className="size-8 shrink-0" />
									)}
								</span>
							</span>
							{source.kind === "imported" && (
								<LanguagePicker
									value={source.dictionary.sourceLang}
									onChange={(sourceLang) => update.mutate({ id: source.id, patch: { sourceLang } })}
									noneLabel={ANY_LANGUAGE}
									isNoneAChoice
									hint="Looked up first in books of this language"
									aria-label={`Language of ${source.dictionary.name}`}
									className="max-w-56"
								/>
							)}
						</span>
					</div>
				);
			})}

			{/* Wikipedia answers what no dictionary has, so it stays last and cannot be moved. */}
			<div className={LIST_ROW} data-testid="dictionary-row" data-source="wikipedia">
				{canDrag && <GripSpace />}
				<span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">
					<span className="flex min-w-0 flex-1 basis-40 flex-col">
						<span className={LIST_ROW_LABEL}>Wikipedia</span>
						<span className={LIST_ROW_SUB}>Online, always last</span>
					</span>
					<span className="ms-auto flex shrink-0 items-center gap-3">
						<Switch
							className="shrink-0"
							checked={settings?.wikipediaEnabled ?? true}
							onCheckedChange={(enabled) => saveSettings.mutate({ wikipediaEnabled: enabled })}
							aria-label="Use Wikipedia"
						/>
						<span aria-hidden className="size-8 shrink-0" />
					</span>
				</span>
			</div>

			{importing && <ImportRow state={importing} hasGrip={canDrag} />}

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
									onSelect: () =>
										removeWithUndo(menuSource.dictionary.id, menuSource.dictionary.name),
								},
							]
						: []),
				]}
			/>
		</>
	);
}

const ANY_LANGUAGE = "Any language";

const sourceName = (source: LookupSource) =>
	source.kind === "wiktionary" ? "Wiktionary" : source.dictionary.name;

const PHASE_LABEL = { copying: "Copying", words: "Adding words" } as const;

function ImportRow({
	state,
	hasGrip,
}: {
	state: Extract<DictionaryImportState, { status: "running" }>;
	hasGrip: boolean;
}) {
	const percent = Math.round((state.progress?.fraction ?? 0) * 100);
	const phase = state.progress ? PHASE_LABEL[state.progress.phase] : "Reading";
	return (
		<div className={LIST_ROW} role="status" data-testid="dictionary-importing">
			{hasGrip && <GripSpace />}
			<span className="flex min-w-0 flex-1 flex-col gap-2">
				<span className={`${LIST_ROW_LABEL} wrap-anywhere`}>{state.label}</span>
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
