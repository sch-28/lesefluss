import type { ReadingListEntry } from "@lesefluss/book-import/reading-list/cbl";
import {
	parseReadingOrderText,
	type UnparsedLine,
} from "@lesefluss/book-import/reading-list/reading-order-text";
import { COLLECTION_NAME_MAX } from "@lesefluss/core";
import { BusyLabel } from "@lesefluss/ui/busy-label";
import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { Label } from "@lesefluss/ui/label";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { useNavigate } from "@tanstack/react-router";
import { FileUp, LogIn } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { EntryDialog } from "../../components/entry-dialog";
import { useSyncContext } from "../../contexts/sync-context";
import { useDesktopOverlay } from "../../hooks/use-media-query";
import { pickReadingListFile } from "../../services/book-import/sources/file-picker";
import { fetchReadingOrderUrl, readReadingListFile } from "../../services/reading-list-import";
import { formatCount } from "../../utils/format-number";
import { log } from "../../utils/log";
import { textareaClass } from "./book-edit-fields";
import { ERROR_TOASTS } from "./import-errors";

export type ReadingListDraft = { name: string; entries: ReadingListEntry[] };

type Source = "paste" | "url" | "file";
type Preview = ReadingListDraft & { unparsed: UnparsedLine[] };

const SOURCES = [
	{ value: "paste", label: "Paste" },
	{ value: "url", label: "Link" },
	{ value: "file", label: ".cbl file" },
] as const;

const UNPARSED_SHOWN = 20;
/** How long typing must pause before a paste with no issue says so, instead of flickering. */
export const TYPING_SETTLE_MS = 600;
const ENTRIES_SHOWN = 5;

/** A default name that no collection has yet: "Reading order 2" beside "Reading order". */
export function unusedName(name: string, taken: readonly string[]): string {
	const names = new Set(taken.map((n) => n.trim().toLowerCase()));
	if (!names.has(name.toLowerCase())) return name;
	for (let n = 2; ; n++) {
		const suffix = ` ${n}`;
		const candidate = `${name.slice(0, COLLECTION_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
		if (!names.has(candidate.toLowerCase())) return candidate;
	}
}

function errorMessage(err: unknown, fallback: string): string {
	const code = err instanceof Error ? err.message : "";
	const known = ERROR_TOASTS[code];
	if (known) return known.msg;
	log.warn("collections", "reading list preview failed:", err);
	return fallback;
}

function pastedPreview(text: string): { preview: Preview | null; error: string | null } {
	if (!text.trim()) return { preview: null, error: null };
	try {
		return { preview: parseReadingOrderText(text), error: null };
	} catch (err) {
		return { preview: null, error: errorMessage(err, "Couldn't read this list") };
	}
}

/**
 * Where a reading list comes in: pasted lines, a reading-order page, or a .cbl.
 * Every source ends in the same preview, and only Create makes the collection.
 * `initialName`, the name already typed for the collection, wins over the
 * list's own; `takenNames` keep the default from repeating a collection's name.
 * On desktop the body keeps one height and Create one place for every source.
 */
export function ReadingListImportDialog({
	open,
	isCreating,
	initialName = "",
	takenNames = [],
	onClose,
	onCreate,
}: {
	open: boolean;
	isCreating: boolean;
	initialName?: string;
	takenNames?: readonly string[];
	onClose: () => void;
	onCreate: (list: ReadingListDraft) => void;
}) {
	const isDesktop = useDesktopOverlay();
	const { isLoggedIn } = useSyncContext();
	const navigate = useNavigate();
	const [source, setSource] = useState<Source>("paste");
	const [text, setText] = useState("");
	const [settledText, setSettledText] = useState("");
	const [url, setUrl] = useState("");
	const [loaded, setLoaded] = useState<Preview | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const typedName = initialName.trim() || null;
	const [name, setName] = useState<string | null>(typedName);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset only when the dialog opens
	useEffect(() => {
		if (!open) return;
		setSource("paste");
		setText("");
		setSettledText("");
		setUrl("");
		setLoaded(null);
		setLoadError(null);
		setName(typedName);
	}, [open]);

	useEffect(() => {
		const timer = setTimeout(() => setSettledText(text), TYPING_SETTLE_MS);
		return () => clearTimeout(timer);
	}, [text]);
	const deferredText = useDeferredValue(text);
	const pasted = useMemo(() => pastedPreview(deferredText), [deferredText]);
	// A half-typed first issue parses as none; say "No issues found" only once typing pauses.
	const isTyping = source === "paste" && text !== settledText;
	const preview = source === "paste" ? pasted.preview : loaded;
	const error = source === "paste" ? pasted.error : loadError;
	const defaultName = useMemo(
		() => (preview ? unusedName(preview.name, takenNames) : ""),
		[preview, takenNames],
	);
	const listName = (name ?? defaultName).trim();
	const canCreate = !isCreating && !isLoading && !!preview?.entries.length && listName.length > 0;

	const changeSource = (next: Source) => {
		setSource(next);
		setLoaded(null);
		setLoadError(null);
	};

	// The list shown stays until another replaces it: a dismissed picker keeps it.
	const load = async (read: () => Promise<Preview>) => {
		setIsLoading(true);
		setLoadError(null);
		try {
			setLoaded(await read());
		} catch (err) {
			if (!(err instanceof Error && err.message === "CANCELLED")) {
				setLoaded(null);
				setLoadError(errorMessage(err, "Couldn't load this reading order"));
			}
		} finally {
			setIsLoading(false);
		}
	};

	const loadUrl = () => {
		const trimmed = url.trim();
		if (!trimmed || isLoading) return;
		void load(() => fetchReadingOrderUrl(trimmed));
	};

	const pickFile = () =>
		void load(async () => {
			const file = await pickReadingListFile();
			return { ...readReadingListFile(file.bytes, file.name), unparsed: [] };
		});

	return (
		<EntryDialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			title="Import reading order"
			description="Paste a list with one issue per line, load a reading order from comicbookreadingorders.com, or pick a ComicRack .cbl file."
			dismissable={!isCreating}
			contentClassName="sm:max-w-xl"
		>
			<form
				noValidate
				className={cn("flex flex-col gap-3", isDesktop && "h-[min(28rem,calc(100dvh-16rem))]")}
				onSubmit={(e) => {
					e.preventDefault();
					if (canCreate && preview) onCreate({ name: listName, entries: preview.entries });
				}}
			>
				<div
					className={cn(
						"flex flex-col gap-3",
						isDesktop && "-mx-1 min-h-0 flex-1 overflow-y-auto px-1 pb-1 [&>*]:shrink-0",
					)}
				>
					<SegmentedControl
						aria-label="Reading order source"
						value={source}
						onValueChange={changeSource}
						options={SOURCES}
						disabled={isCreating || isLoading}
					/>

					{source === "paste" && (
						<textarea
							aria-label="Reading order"
							rows={preview ? 3 : 6}
							value={text}
							onChange={(e) => setText(e.target.value)}
							disabled={isCreating}
							placeholder={"Avengers Vol. 5 #1-3\nNew Avengers Vol. 3 #1 (2013)\nInfinity (Event)"}
							className={`${textareaClass} max-h-[30dvh] resize-y`}
						/>
					)}

					{source === "url" &&
						(isLoggedIn ? (
							<div className="flex gap-2">
								<InputHitArea className="min-w-0 flex-1">
									<Input
										type="url"
										inputMode="url"
										autoCapitalize="off"
										autoCorrect="off"
										spellCheck={false}
										enterKeyHint="go"
										aria-label="Reading order link"
										placeholder="https://comicbookreadingorders.com/…"
										value={url}
										onChange={(e) => {
											setUrl(e.target.value);
											setLoadError(null);
										}}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.preventDefault();
												loadUrl();
											}
										}}
										disabled={isLoading || isCreating}
									/>
								</InputHitArea>
								<Button
									type="button"
									variant="outline"
									onClick={loadUrl}
									disabled={!url.trim() || isLoading || isCreating}
								>
									<BusyLabel isBusy={isLoading} label="Load" busyLabel="Loading…" hasSpinner />
								</Button>
							</div>
						) : (
							<div className="flex flex-col gap-3">
								<p className="m-0 text-muted-foreground text-sm">
									Sign in to load a reading order from a link. Without an account, copy the list
									from the page and paste it.
								</p>
								<Button
									type="button"
									variant="outline"
									className="self-start"
									onClick={() => {
										onClose();
										void navigate({ to: "/tabs/settings/sync" });
									}}
								>
									<LogIn aria-hidden />
									Sign in
								</Button>
							</div>
						))}

					{source === "file" && (
						<Button
							type="button"
							variant="outline"
							onClick={pickFile}
							disabled={isLoading || isCreating}
							className="self-start"
						>
							<FileUp aria-hidden />
							<BusyLabel
								isBusy={isLoading}
								label="Choose .cbl file"
								busyLabel="Reading…"
								hasSpinner
							/>
						</Button>
					)}

					{error && (
						<p
							role="alert"
							data-testid="reading-list-error"
							className="m-0 text-destructive text-sm"
						>
							{error}
						</p>
					)}

					{preview && (
						<ReadingListPreview
							preview={preview}
							name={name ?? defaultName}
							isDesktop={isDesktop}
							isTyping={isTyping}
							onName={setName}
						/>
					)}
				</div>

				<Button type="submit" disabled={!canCreate} className="w-full md:ml-auto md:w-auto">
					<BusyLabel
						isBusy={isCreating}
						label={
							preview?.entries.length
								? `Create collection of ${formatCount(preview.entries.length)}`
								: "Create collection"
						}
						busyLabel="Creating…"
						hasSpinner
					/>
				</Button>
			</form>
		</EntryDialog>
	);
}

function ReadingListPreview({
	preview,
	name,
	isDesktop,
	isTyping,
	onName,
}: {
	preview: Preview;
	name: string;
	isDesktop: boolean;
	isTyping: boolean;
	onName: (name: string) => void;
}) {
	const { entries, unparsed } = preview;
	const [showsAll, setShowsAll] = useState(false);
	const [showsSkipped, setShowsSkipped] = useState(false);
	const shownEntries = showsAll ? entries : entries.slice(0, ENTRIES_SHOWN);
	const shownUnparsed = unparsed.slice(0, UNPARSED_SHOWN);
	const toggle = cn("px-0", !isDesktop && "min-h-11");
	const isNameMissing = !name.trim();
	return (
		<section aria-label="Preview" className="flex flex-col gap-2">
			<Label htmlFor="reading-list-name">Name</Label>
			<InputHitArea>
				<Input
					id="reading-list-name"
					aria-label="Collection name"
					placeholder="Collection name"
					maxLength={COLLECTION_NAME_MAX}
					value={name}
					aria-invalid={isNameMissing || undefined}
					aria-describedby={isNameMissing ? "reading-list-name-missing" : undefined}
					onChange={(e) => onName(e.target.value)}
				/>
			</InputHitArea>
			{isNameMissing && (
				<p id="reading-list-name-missing" className="m-0 text-destructive text-sm">
					Give the collection a name to create it.
				</p>
			)}
			<p
				className={cn("m-0 text-sm", entries.length === 0 && isTyping && "invisible")}
				data-testid="reading-list-count"
			>
				{entries.length === 0
					? "No issues found"
					: `${entries.length === 1 ? "1 entry" : `${formatCount(entries.length)} entries`}, in this order`}
			</p>
			{entries.length > 0 && (
				<ol className="m-0 list-decimal rounded-md border border-border py-1 pr-2 pl-9 text-sm">
					{shownEntries.map((entry, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a list may name one issue twice
						<li key={i} className="py-0.5">
							{entry.title}
						</li>
					))}
				</ol>
			)}
			{entries.length > ENTRIES_SHOWN && (
				<Button
					type="button"
					variant="link"
					size="sm"
					className={cn("self-start", toggle)}
					aria-expanded={showsAll}
					onClick={() => setShowsAll((shows) => !shows)}
				>
					{showsAll ? "Show fewer" : `Show all ${formatCount(entries.length)}`}
				</Button>
			)}
			{unparsed.length > 0 && (
				<div className="flex flex-col gap-1" data-testid="reading-list-unparsed">
					<div className="flex flex-wrap items-center gap-x-2">
						<p className="m-0 text-muted-foreground text-sm">
							{unparsed.length === 1
								? "1 line isn't an issue and is skipped"
								: `${formatCount(unparsed.length)} lines aren't issues and are skipped`}
						</p>
						<Button
							type="button"
							variant="link"
							size="sm"
							className={toggle}
							aria-expanded={showsSkipped}
							onClick={() => setShowsSkipped((shows) => !shows)}
						>
							{showsSkipped ? "Hide" : "Show"}
						</Button>
					</div>
					{showsSkipped && (
						<ul className="m-0 list-none p-0 text-muted-foreground text-xs">
							{shownUnparsed.map((line) => (
								<li key={line.lineNo} className="truncate">
									Line {line.lineNo}: {line.text}
								</li>
							))}
							{unparsed.length > UNPARSED_SHOWN && (
								<li>and {formatCount(unparsed.length - UNPARSED_SHOWN)} more</li>
							)}
						</ul>
					)}
				</div>
			)}
		</section>
	);
}
