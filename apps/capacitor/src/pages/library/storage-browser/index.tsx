import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { SearchField } from "@lesefluss/ui/search-field";
import { SegmentedControl, type SegmentedOption } from "@lesefluss/ui/segmented-control";
import { cn } from "@lesefluss/ui/utils";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { AlertTriangle, ChevronRight, FileText, Folder, HardDrive, Loader2 } from "lucide-react";
import { useCallback, useState } from "react";
import { goBack } from "@/components/app-shell/go-back";
import { PageHeader } from "@/components/app-shell/page-header";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { PageContainer } from "@/components/page-container";
import { SettingsSection } from "@/components/settings/settings-section";
import { CONNECTOR_KIND_LABEL, type Connection } from "@/services/connectors/connections";
import type { ImportMode } from "@/services/connectors/storage-import";
import { type StorageFile, sourceIdentityOf } from "@/services/connectors/storage-source";
import { queryHooks } from "@/services/db/hooks";
import { formatBytes } from "@/utils/format-bytes";
import { type ImportSummary, useStorageBrowser } from "./use-storage-browser";
import { WatchFolderCard } from "./watch-folder-card";

const IMPORT_MODES: readonly SegmentedOption<ImportMode>[] = [
	{ value: "stream", label: "Stream from your storage" },
	{ value: "download", label: "Download to this device" },
];

/** The fixed bar's height, so the list's end scrolls clear of it whichever rows the bar shows. */
function useFixedBarHeight() {
	const [height, setHeight] = useState(0);
	const ref = useCallback((el: HTMLDivElement | null) => {
		if (!el) return;
		const measure = () => setHeight(el.getBoundingClientRect().height);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		return () => {
			observer.disconnect();
			setHeight(0);
		};
	}, []);
	return { ref, height };
}

/** Reserves the list's room while a folder loads, so the bar below does not jump. */
const LOADING_HEIGHT = "min-h-[50vh]";

export default function StorageBrowserPage({ connectionId }: { connectionId?: string }) {
	const { data: settings } = queryHooks.useSettings();
	const { data: connections } = queryHooks.useConnections();
	const connection = connections?.find((c) => c.id === connectionId && c.connectedHere);

	if (connectionId && connection) return <Browser connection={connection} />;
	return (
		<div className="bg-background">
			<PageHeader width="text" title="From your storage" icon={HardDrive} backTo="/tabs/library" />
			<PageBody width="text">
				<ConnectionList
					enabled={settings?.useOwnStorage ?? false}
					connections={settings === undefined ? undefined : connections}
					missing={!!connectionId && connections !== undefined}
				/>
			</PageBody>
		</div>
	);
}

function ConnectionList({
	enabled,
	connections,
	missing,
}: {
	enabled: boolean;
	connections: Connection[] | undefined;
	missing: boolean;
}) {
	const usable = connections?.filter((c) => c.connectedHere) ?? [];
	if (connections === undefined) return <div className={LOADING_HEIGHT} />;
	return (
		<>
			{missing && (
				<p className="m-0 px-4 pb-3 text-muted-foreground text-sm">
					That connection isn't set up on this device.
				</p>
			)}
			<SettingsSection title="Connections">
				{(!enabled || usable.length === 0) && (
					<p className="m-0 px-4 py-3 text-muted-foreground text-sm">
						No storage is connected on this device yet.
					</p>
				)}
				{enabled &&
					usable.map((c) => (
						<Link
							key={c.id}
							to="/tabs/library/storage"
							search={{ connection: c.id }}
							className={cn(LIST_ROW, "hover:bg-muted")}
							data-testid="storage-connection"
						>
							<HardDrive className="shrink-0 text-muted-foreground" />
							<div className="min-w-0 flex-1">
								<div className={cn("truncate", LIST_ROW_LABEL)}>{c.label}</div>
								<div className={cn("truncate", LIST_ROW_SUB)}>
									{CONNECTOR_KIND_LABEL[c.kind]} · {c.displayHost}
								</div>
							</div>
							<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
						</Link>
					))}
				<div className="p-3">
					<Button variant="outline" className="w-full md:w-fit" asChild>
						<Link to="/tabs/settings/storage">Manage in Settings</Link>
					</Button>
				</div>
			</SettingsSection>
		</>
	);
}

function Browser({ connection }: { connection: Connection }) {
	const router = useRouter();
	const browser = useStorageBrowser(connection.id, connection.label);
	const [query, setQuery] = useState("");
	const files = browser.entries.filter((e): e is StorageFile => e.kind === "file");
	const pickedCount = files.filter((f) => browser.picked.has(f.key) && !f.unavailable).length;
	const isOpds = connection.kind === "opds";
	const bar = useFixedBarHeight();

	const back = () => {
		if (browser.trail.length > 1 && !browser.run) browser.goUpTo(browser.trail.length - 2);
		else goBack(router, "/tabs/library/storage");
	};

	return (
		<div className="bg-background">
			<PageHeader width="text" title={connection.label} icon={HardDrive} onBack={back} />
			<PageBody
				width="text"
				fixedBar
				className="flex-1"
				style={bar.height > 0 ? { paddingBottom: bar.height + 24 } : undefined}
			>
				{isOpds && (
					<form
						className="px-4 pb-2"
						onSubmit={(e) => {
							e.preventDefault();
							void browser.search(query);
						}}
					>
						<SearchField
							value={query}
							onValueChange={setQuery}
							onClear={() => setQuery("")}
							placeholder="Search this catalog"
							aria-label="Search this catalog"
							enterKeyHint="search"
						/>
					</form>
				)}

				<nav aria-label="Folders" className="flex flex-wrap items-center gap-1 px-4 pb-2 text-xs">
					{browser.trail.map((crumb, i) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: the trail is a stack, so depth is a crumb's identity
						<span key={`${i}-${crumb.location}`} className="flex items-center gap-1">
							{i > 0 && <span className="text-muted-foreground">/</span>}
							{i === browser.trail.length - 1 ? (
								<span className="text-foreground">{crumb.title || "Untitled"}</span>
							) : (
								<button
									type="button"
									className="text-muted-foreground underline-offset-2 hover:underline"
									onClick={() => browser.goUpTo(i)}
								>
									{crumb.title || "Untitled"}
								</button>
							)}
						</span>
					))}
				</nav>

				{browser.folderPath && !browser.summary && (
					<WatchFolderCard
						connectionId={connection.id}
						folderPath={browser.folderPath}
						folderName={browser.trail[browser.trail.length - 1]?.title ?? ""}
						disabled={!!browser.run}
					/>
				)}

				{browser.summary ? (
					<Summary summary={browser.summary} onDone={browser.dismissSummary} />
				) : browser.loading && browser.entries.length === 0 ? (
					<div className={cn(LOADING_HEIGHT, "flex items-center justify-center")}>
						<Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" />
					</div>
				) : browser.error && browser.entries.length === 0 ? (
					<div
						className={cn(
							LOADING_HEIGHT,
							"flex flex-col items-center gap-3 px-6 pt-10 text-center",
						)}
					>
						<AlertTriangle className="size-8 text-muted-foreground" />
						<p className="m-0 text-sm" role="alert">
							{browser.error}
						</p>
						<Button variant="outline" onClick={browser.retry}>
							Try again
						</Button>
					</div>
				) : browser.entries.length === 0 ? (
					<p className="m-0 px-4 py-6 text-muted-foreground text-sm">
						{isOpds ? "Nothing to show here." : "No books or folders here."}
					</p>
				) : (
					<SettingsSection>
						{browser.entries.map((entry) =>
							entry.kind === "folder" ? (
								<button
									key={entry.key}
									type="button"
									className={cn(LIST_ROW, "w-full text-left hover:bg-muted")}
									onClick={() => browser.open({ location: entry.location, title: entry.name })}
									disabled={!!browser.run}
									data-testid="storage-folder"
								>
									<Folder className="shrink-0 text-muted-foreground" />
									<span className={cn("min-w-0 flex-1 truncate", LIST_ROW_LABEL)}>
										{entry.name}
									</span>
									<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
								</button>
							) : (
								<FileRow
									key={entry.key}
									file={entry}
									checked={browser.picked.has(entry.key)}
									inLibrary={browser.inLibrary.has(sourceIdentityOf(entry.sourcePath))}
									disabled={!!browser.run}
									onToggle={() => browser.toggle(entry)}
								/>
							),
						)}
						{browser.hasMore && (
							<div className="p-3">
								<Button variant="outline" onClick={browser.loadMore} disabled={browser.loading}>
									{browser.loading && <Loader2 className="animate-spin" />} Load more
								</Button>
							</div>
						)}
						{browser.error && browser.entries.length > 0 && (
							<p className="m-0 px-4 py-2 text-muted-foreground text-xs" role="alert">
								{browser.error}
							</p>
						)}
					</SettingsSection>
				)}
			</PageBody>

			{!browser.summary && (
				<div
					ref={bar.ref}
					data-toast-clear
					className="fixed inset-x-0 bottom-0 z-40 border-border border-t bg-card pb-[var(--safe-bottom)] md:left-[var(--side-nav-w)]"
				>
					{browser.run ? (
						<PageContainer width="text" className="flex items-center gap-3 px-4 py-3">
							<div className="min-w-0 flex-1">
								<p className="m-0 truncate text-sm">
									{browser.run.progress.total > 1
										? `Importing ${Math.min(browser.run.progress.done + 1, browser.run.progress.total)} of ${browser.run.progress.total}`
										: "Importing"}
									{browser.run.progress.current && ` · ${browser.run.progress.current}`}
								</p>
								<Progress
									value={browser.run.filePct}
									className="mt-2 h-1"
									aria-label="Import progress"
								/>
							</div>
							<Button variant="outline" onClick={browser.run.cancel}>
								Cancel
							</Button>
						</PageContainer>
					) : (
						<PageContainer width="text" className="flex flex-col gap-2 px-4 py-3">
							<SegmentedControl
								aria-label="How to import"
								value={browser.mode}
								onValueChange={browser.setMode}
								options={IMPORT_MODES}
								className="md:max-w-md"
								data-testid="storage-import-mode"
							/>
							<p className="m-0 text-muted-foreground text-xs">
								{browser.mode === "stream"
									? "Comics and scanned PDFs read from your storage as you go; nothing is kept here. Other books are downloaded."
									: "Each file is downloaded and kept on this device, so it reads without a connection."}
							</p>
							<div className="flex gap-2">
								<Button
									variant="outline"
									className="flex-1 md:flex-none"
									disabled={files.length === 0 || browser.loading}
									onClick={() => void browser.importAllAsCollection()}
								>
									{isOpds ? "Import all as collection" : "Import folder as collection"}
								</Button>
								<Button
									className="flex-1 md:flex-none"
									disabled={pickedCount === 0}
									onClick={() => void browser.importPicked()}
								>
									{pickedCount > 0 ? `Import ${pickedCount}` : "Import"}
								</Button>
							</div>
						</PageContainer>
					)}
				</div>
			)}
		</div>
	);
}

function FileRow({
	file,
	checked,
	inLibrary,
	disabled,
	onToggle,
}: {
	file: StorageFile;
	checked: boolean;
	inLibrary: boolean;
	disabled: boolean;
	onToggle: () => void;
}) {
	const blocked = !!file.unavailable;
	const sub = blocked
		? file.unavailable
		: inLibrary
			? "In your library"
			: file.size !== null
				? formatBytes(file.size)
				: "Size unknown";
	return (
		<label
			className={cn(LIST_ROW, blocked ? "opacity-60" : "cursor-pointer hover:bg-muted")}
			data-testid="storage-file"
		>
			<input
				type="checkbox"
				className="size-5 shrink-0 accent-primary"
				checked={checked && !blocked}
				disabled={blocked || disabled}
				onChange={onToggle}
			/>
			<FileText className="shrink-0 text-muted-foreground" />
			<div className="min-w-0 flex-1">
				<div className={cn("truncate", LIST_ROW_LABEL)}>{file.name}</div>
				<div className={LIST_ROW_SUB}>{sub}</div>
			</div>
		</label>
	);
}

function Summary({ summary, onDone }: { summary: ImportSummary; onDone: () => void }) {
	const navigate = useNavigate();
	const added = summary.imported;
	const headline =
		added === 0 && summary.alreadyHad === 0
			? "No books added"
			: `Added ${added} ${added === 1 ? "book" : "books"}`;
	return (
		<div className="flex flex-col gap-4 px-4 pt-6" data-testid="storage-summary">
			<div>
				<p className="m-0 font-semibold text-lg">{headline}</p>
				<p className="m-0 mt-1 text-muted-foreground text-sm">
					{[
						summary.alreadyHad > 0 &&
							`${summary.alreadyHad} already in your library, not added again.`,
						summary.cancelled && "Stopped after the file that was in progress.",
					]
						.filter(Boolean)
						.join(" ") || "They're in your library now."}
				</p>
			</div>
			{summary.failures.length > 0 && (
				<div className="overflow-hidden rounded-lg border border-border">
					<p className="m-0 border-border border-b bg-muted/50 px-3 py-2 font-medium text-muted-foreground text-xs">
						{summary.failures.length} {summary.failures.length === 1 ? "file" : "files"} couldn't be
						imported
					</p>
					<ul className="m-0 list-none divide-y divide-border p-0">
						{summary.failures.map((failure) => (
							<li key={failure.file.key} className="px-3 py-2">
								<div className="truncate font-medium text-sm">{failure.file.name}</div>
								<div className="text-muted-foreground text-xs">{failure.reason}</div>
							</li>
						))}
					</ul>
				</div>
			)}
			<div className="flex gap-2">
				{summary.collectionId && (
					<Button
						onClick={() =>
							navigate({
								to: "/tabs/library",
								search: { collection: summary.collectionId ?? undefined },
							})
						}
					>
						Open collection
					</Button>
				)}
				<Button variant="outline" onClick={onDone}>
					Done
				</Button>
			</div>
		</div>
	);
}
