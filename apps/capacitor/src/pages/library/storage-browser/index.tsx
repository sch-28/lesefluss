import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { SearchField } from "@lesefluss/ui/search-field";
import { cn } from "@lesefluss/ui/utils";
import { Link, useRouter } from "@tanstack/react-router";
import { AlertTriangle, ChevronRight, HardDrive, Loader2 } from "lucide-react";
import { Fragment, useCallback, useState } from "react";
import { goBack } from "@/components/app-shell/go-back";
import { PageHeader } from "@/components/app-shell/page-header";
import { EmptyState } from "@/components/empty-state";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_SUB } from "@/components/list-row";
import { PageBody } from "@/components/page-body";
import { PageContainer } from "@/components/page-container";
import { SettingsSection } from "@/components/settings/settings-section";
import { CONNECTOR_KIND_LABEL, type Connection } from "@/services/connectors/connections";
import { extensionOf } from "@/services/connectors/formats";
import { coverPreviewOf } from "@/services/connectors/storage-import";
import {
	type FolderStats,
	type StorageFile,
	sourceIdentityOf,
} from "@/services/connectors/storage-source";
import { queryHooks } from "@/services/db/hooks";
import type { ImportSlot } from "@/services/db/queries/collections";
import { slotFromParam } from "../collection-import-request";
import { FileRow, FolderRow, PickAllRow } from "./entry-rows";
import { ImportFooter } from "./import-footer";
import { ImportResult } from "./import-result";
import { ImportSheet } from "./import-sheet";
import { useInViewLoads } from "./use-in-view-loads";
import { type Crumb, type ImportRun, useStorageBrowser } from "./use-storage-browser";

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

/** The connection the page opens straight away: the only one set up here, so a picker would be one more tap. */
export function directConnection(
	enabled: boolean,
	connections: Connection[] | undefined,
): Connection | null {
	if (!enabled || !connections) return null;
	const usable = connections.filter((c) => c.connectedHere);
	return usable.length === 1 ? usable[0] : null;
}

/**
 * `intoCollectionId`: the collection every import joins, when the browser was
 * opened from it. `slot`: the empty place in it that one imported file takes.
 */
export default function StorageBrowserPage({
	connectionId,
	intoCollectionId: askedInto,
	slot,
}: {
	connectionId?: string;
	intoCollectionId?: string;
	slot?: string;
}) {
	const { data: settings } = queryHooks.useSettings();
	const { data: connections } = queryHooks.useConnections();
	const { data: collections } = queryHooks.useCollections();
	// A collection deleted meanwhile (here or on another device) must not gain memberships.
	const intoCollectionId =
		askedInto && (collections === undefined || collections.some((c) => c.id === askedInto))
			? askedInto
			: undefined;
	const enabled = settings?.useOwnStorage ?? false;
	const connection = connectionId
		? connections?.find((c) => c.id === connectionId && c.connectedHere)
		: directConnection(enabled, settings === undefined ? undefined : connections);

	if (connection) {
		return (
			<Browser
				key={connection.id}
				connection={connection}
				backTo={connectionId ? "/tabs/library/storage" : "/tabs/library"}
				intoCollectionId={intoCollectionId}
				slot={slotFromParam(slot, intoCollectionId)}
			/>
		);
	}
	return (
		<div className="bg-background">
			<PageHeader width="text" title="From your storage" icon={HardDrive} backTo="/tabs/library" />
			<PageBody width="text">
				<ConnectionList
					enabled={enabled}
					connections={settings === undefined ? undefined : connections}
					missing={!!connectionId && connections !== undefined}
					intoCollectionId={intoCollectionId}
					slot={slot}
				/>
			</PageBody>
		</div>
	);
}

function ConnectionList({
	enabled,
	connections,
	missing,
	intoCollectionId,
	slot,
}: {
	enabled: boolean;
	connections: Connection[] | undefined;
	missing: boolean;
	intoCollectionId: string | undefined;
	slot: string | undefined;
}) {
	const usable = connections?.filter((c) => c.connectedHere) ?? [];
	if (connections === undefined) return <div className={LOADING_HEIGHT} />;
	if (!enabled || usable.length === 0) {
		return (
			<EmptyState
				page
				icon={HardDrive}
				title={enabled ? "No storage connected here" : "Read from your own storage"}
				action={
					<Button asChild>
						<Link to="/tabs/settings/storage">Set up in Settings</Link>
					</Button>
				}
				data-testid="storage-setup"
			>
				{missing
					? "That connection isn't set up on this device. Add it in Settings to import from it."
					: "Connect an S3 bucket or an OPDS catalog to import books from it, or read comics straight from it."}
			</EmptyState>
		);
	}
	return (
		<>
			{missing && (
				<p className="m-0 px-4 pb-3 text-muted-foreground text-sm">
					That connection isn't set up on this device.
				</p>
			)}
			<SettingsSection title="Connections">
				{usable.map((c) => (
					<Link
						key={c.id}
						to="/tabs/library/storage"
						search={{
							connection: c.id,
							...(intoCollectionId ? { into: intoCollectionId } : {}),
							...(intoCollectionId && slot ? { slot } : {}),
						}}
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

/** Where the open folder sits, under the header once a folder deeper than the root is open. */
function Breadcrumb({
	trail,
	disabled,
	onPick,
}: {
	trail: Crumb[];
	disabled: boolean;
	onPick: (index: number) => void;
}) {
	return (
		<nav aria-label="Folders" className="px-1 pb-3">
			<ol className="m-0 flex list-none flex-wrap items-center gap-1 p-0">
				{trail.map((crumb, i) => {
					const title = crumb.title || "Untitled";
					const isHere = i === trail.length - 1;
					return (
						// biome-ignore lint/suspicious/noArrayIndexKey: the trail is a stack, so depth is a crumb's identity
						<li key={`${i}-${crumb.location}`} className="flex min-w-0 items-center gap-1">
							{i > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
							{isHere ? (
								<span
									aria-current="page"
									className="max-w-48 truncate px-3 font-medium text-foreground text-sm"
								>
									{title}
								</span>
							) : (
								<Button
									variant="ghost"
									size="sm"
									className="max-w-48 font-normal text-muted-foreground"
									disabled={disabled}
									onClick={() => onPick(i)}
								>
									<span className="truncate">{title}</span>
								</Button>
							)}
						</li>
					);
				})}
			</ol>
		</nav>
	);
}

function RunBar({ run }: { run: ImportRun }) {
	const { done, total, current } = run.progress;
	const label =
		total === 0
			? "Getting the list of files…"
			: total > 1
				? `Importing ${Math.min(done + 1, total)} of ${total}`
				: "Importing";
	return (
		<PageContainer width="text" className="flex items-center gap-3 px-4 py-3">
			<div className="min-w-0 flex-1">
				<p className="m-0 truncate text-sm">
					{label}
					{current && <span className="text-muted-foreground">{` · ${current}`}</span>}
				</p>
				<Progress
					value={run.percent}
					className="mt-2 h-1"
					aria-label="Import progress"
					data-testid="storage-import-progress"
				/>
			</div>
			<Button variant="outline" onClick={run.cancel}>
				Cancel
			</Button>
		</PageContainer>
	);
}

function Browser({
	connection,
	backTo,
	intoCollectionId,
	slot,
}: {
	connection: Connection;
	backTo: "/tabs/library/storage" | "/tabs/library";
	intoCollectionId: string | undefined;
	slot: ImportSlot | undefined;
}) {
	const router = useRouter();
	const browser = useStorageBrowser(connection.id, connection.label, intoCollectionId, slot);
	const { data: collections } = queryHooks.useCollections();
	const into = intoCollectionId ? collections?.find((c) => c.id === intoCollectionId) : undefined;
	const [query, setQuery] = useState("");
	const files = browser.entries.filter((e): e is StorageFile => e.kind === "file");
	const isOpds = connection.kind === "opds";
	const bar = useFixedBarHeight();
	const previews = useInViewLoads<string | null>(PREVIEWS_AT_ONCE, COVER_TIMEOUT_MS);
	const folderStats = useInViewLoads<FolderStats>(PREVIEWS_AT_ONCE);
	const source = browser.source;
	const statsOf = source?.folderStats?.bind(source);
	const here = browser.trail[browser.trail.length - 1];

	const back = () => {
		if (browser.trail.length > 1 && !browser.run) browser.goUpTo(browser.trail.length - 2);
		else goBack(router, backTo);
	};

	return (
		<div className="bg-background">
			<PageHeader
				width="text"
				title={here?.title || connection.label}
				icon={HardDrive}
				onBack={back}
			/>
			<PageBody
				width="text"
				fixedBar
				className="flex-1"
				style={bar.height > 0 ? { paddingBottom: bar.height + 24 } : undefined}
			>
				{isOpds && (
					<form
						className="px-4 pb-3"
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

				{browser.trail.length > 1 && !browser.summary && (
					<Breadcrumb trail={browser.trail} disabled={!!browser.run} onPick={browser.goUpTo} />
				)}

				{/* Its own box, so the first section takes no top space under the crumbs or the search. */}
				<div>
					{browser.summary ? (
						<ImportResult summary={browser.summary} onDone={browser.dismissSummary} />
					) : browser.loading && browser.entries.length === 0 ? (
						<div
							className={cn(LOADING_HEIGHT, "flex items-center justify-center")}
							data-testid="storage-pending"
						>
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
									<FolderRow
										key={entry.key}
										folder={entry}
										stats={
											statsOf
												? {
														ref: folderStats.observe(entry.key, (signal) =>
															statsOf(entry.location, signal),
														),
														loaded: folderStats.get(entry.key),
													}
												: null
										}
										disabled={!!browser.run}
										onOpen={() => browser.open({ location: entry.location, title: entry.name })}
									/>
								) : (
									<Fragment key={entry.key}>
										{entry === files[0] && (
											<PickAllRow
												state={browser.pickAll}
												busy={browser.pickingAll}
												disabled={!!browser.run || !browser.canPickAll}
												onToggle={browser.togglePickAll}
											/>
										)}
										<FileRow
											file={entry}
											checked={browser.picked.has(entry.key)}
											inLibrary={browser.inLibrary.has(sourceIdentityOf(entry.sourcePath))}
											inLibraryLabel={intoCollectionId ? "In this collection" : undefined}
											disabled={!!browser.run}
											onToggle={(extend) => browser.toggle(entry, extend)}
											preview={
												source && hasCoverPreview(entry)
													? {
															ref: previews.observe(entry.key, (signal) =>
																coverPreviewOf(source, entry, signal),
															),
															loaded: previews.get(entry.key),
														}
													: null
											}
										/>
									</Fragment>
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
				</div>
			</PageBody>

			{!browser.summary && (
				<div
					ref={bar.ref}
					data-toast-clear
					className="fixed inset-x-0 bottom-0 z-40 border-border border-t bg-card pb-[var(--safe-bottom)] md:left-[var(--side-nav-w)]"
				>
					{browser.run ? (
						<RunBar run={browser.run} />
					) : (
						<PageContainer width="text" className="px-4 py-3">
							<ImportFooter
								files={files}
								picked={browser.pickedFiles}
								loading={browser.loading}
								hasFolders={browser.entries.some((e) => e.kind === "folder")}
								isOpds={isOpds}
								onImportAll={browser.askFolder}
								onImportPicked={browser.askPicked}
							/>
						</PageContainer>
					)}
				</div>
			)}
			<ImportSheet
				request={browser.request}
				intoName={intoCollectionId ? (into?.name ?? "") : undefined}
				onCancel={browser.cancelImport}
				onConfirm={browser.confirmImport}
			/>
		</div>
	);
}

/** Each preview and folder count is a few requests; more at once would crowd out the import. */
const PREVIEWS_AT_ONCE = 2;
const COVER_TIMEOUT_MS = 30_000;

const hasCoverPreview = (file: StorageFile) =>
	!file.unavailable && /^(cbz|pdf)$/.test(extensionOf(file.name));
