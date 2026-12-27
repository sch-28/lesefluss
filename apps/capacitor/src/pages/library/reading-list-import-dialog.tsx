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
import { FileUp } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { EntryDialog } from "../../components/entry-dialog";
import { useSyncContext } from "../../contexts/sync-context";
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
 */
export function ReadingListImportDialog({
	open,
	isCreating,
	onClose,
	onCreate,
}: {
	open: boolean;
	isCreating: boolean;
	onClose: () => void;
	onCreate: (list: ReadingListDraft) => void;
}) {
	const { isLoggedIn } = useSyncContext();
	const [source, setSource] = useState<Source>("paste");
	const [text, setText] = useState("");
	const [url, setUrl] = useState("");
	const [loaded, setLoaded] = useState<Preview | null>(null);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [isLoading, setIsLoading] = useState(false);
	const [name, setName] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		setSource("paste");
		setText("");
		setUrl("");
		setLoaded(null);
		setLoadError(null);
		setName(null);
	}, [open]);

	const deferredText = useDeferredValue(text);
	const pasted = useMemo(() => pastedPreview(deferredText), [deferredText]);
	const preview = source === "paste" ? pasted.preview : loaded;
	const error = source === "paste" ? pasted.error : loadError;
	const listName = (name ?? preview?.name ?? "").trim();
	const canCreate = !isCreating && !isLoading && !!preview?.entries.length && listName.length > 0;

	const changeSource = (next: Source) => {
		setSource(next);
		setLoaded(null);
		setLoadError(null);
		setName(null);
	};

	const load = async (read: () => Promise<Preview>) => {
		setIsLoading(true);
		setLoadError(null);
		setLoaded(null);
		setName(null);
		try {
			setLoaded(await read());
		} catch (err) {
			if (!(err instanceof Error && err.message === "CANCELLED")) {
				setLoadError(errorMessage(err, "Couldn't load this reading list"));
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
			title="Import reading list"
			description="Paste a list with one issue per line, load a reading order from comicbookreadingorders.com, or pick a ComicRack .cbl file."
			dismissable={!isCreating}
			contentClassName="sm:max-w-xl"
		>
			<form
				noValidate
				className="flex flex-col gap-3"
				onSubmit={(e) => {
					e.preventDefault();
					if (canCreate && preview) onCreate({ name: listName, entries: preview.entries });
				}}
			>
				<SegmentedControl
					aria-label="Reading list source"
					value={source}
					onValueChange={changeSource}
					options={SOURCES}
					disabled={isCreating || isLoading}
				/>

				{source === "paste" && (
					<textarea
						aria-label="Reading list"
						rows={6}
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
						<p className="m-0 text-muted-foreground text-sm">
							Sign in to load a reading order from a link. Without an account, copy the list from
							the page and paste it.
						</p>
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
					<p role="alert" data-testid="reading-list-error" className="m-0 text-destructive text-sm">
						{error}
					</p>
				)}

				{preview && <ReadingListPreview preview={preview} name={name} onName={setName} />}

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
	onName,
}: {
	preview: Preview;
	name: string | null;
	onName: (name: string) => void;
}) {
	const { entries, unparsed } = preview;
	const shownUnparsed = unparsed.slice(0, UNPARSED_SHOWN);
	return (
		<section aria-label="Preview" className="flex flex-col gap-2">
			<Label htmlFor="reading-list-name">Name</Label>
			<InputHitArea>
				<Input
					id="reading-list-name"
					aria-label="Collection name"
					placeholder="Collection name"
					maxLength={COLLECTION_NAME_MAX}
					value={name ?? preview.name}
					onChange={(e) => onName(e.target.value)}
				/>
			</InputHitArea>
			<p className="m-0 text-sm" data-testid="reading-list-count">
				{entries.length === 0
					? "No issues found"
					: `${entries.length === 1 ? "1 entry" : `${formatCount(entries.length)} entries`}, in this order`}
			</p>
			{entries.length > 0 && (
				<ol className="m-0 max-h-40 list-decimal overflow-y-auto rounded-md border border-border py-1 pr-2 pl-9 text-sm">
					{entries.map((entry, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a list may name one issue twice
						<li key={i} className="py-0.5">
							{entry.title}
						</li>
					))}
				</ol>
			)}
			{unparsed.length > 0 && (
				<div className="flex flex-col gap-1" data-testid="reading-list-unparsed">
					<p className="m-0 text-muted-foreground text-sm">
						{unparsed.length === 1
							? "1 line isn't an issue and is skipped:"
							: `${formatCount(unparsed.length)} lines aren't issues and are skipped:`}
					</p>
					<ul className="m-0 max-h-28 list-none overflow-y-auto p-0 text-muted-foreground text-xs">
						{shownUnparsed.map((line) => (
							<li key={line.lineNo} className="truncate">
								Line {line.lineNo}: {line.text}
							</li>
						))}
						{unparsed.length > UNPARSED_SHOWN && (
							<li>and {formatCount(unparsed.length - UNPARSED_SHOWN)} more</li>
						)}
					</ul>
				</div>
			)}
		</section>
	);
}
