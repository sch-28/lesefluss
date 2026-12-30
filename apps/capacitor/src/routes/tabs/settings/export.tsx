import { Button } from "@lesefluss/ui/button";
import { Label } from "@lesefluss/ui/label";
import { Progress } from "@lesefluss/ui/progress";
import { RadioGroup, RadioGroupItem } from "@lesefluss/ui/radio-group";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@lesefluss/ui/select";
import { useMutation } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Archive, Download, Highlighter, Loader2 } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/app-shell/page-header";
import { Card } from "@/components/card";
import { EmptyState } from "@/components/empty-state";
import { PageBody } from "@/components/page-body";
import { Section } from "@/components/section-header";
import { RestoreBackup } from "@/components/settings/restore-backup";
import { SettingsRow } from "@/components/settings/settings-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { useToast } from "@/components/toast";
import {
	type BackupJob,
	cancelBackup,
	deliverBackup,
	getBackupJob,
	type LeftOutLine,
	type LeftOutReason,
	resetBackup,
	startBackup,
	useBackupJob,
} from "@/services/backup";
import { queryHooks } from "@/services/db/hooks";
import { type ExportFormat, type ExportScope, exportHighlights } from "@/services/export";
import { formatBytes } from "@/utils/format-bytes";
import { formatCount } from "@/utils/format-number";
import { IS_WEB } from "@/utils/platform";

export const Route = createFileRoute("/tabs/settings/export")({
	component: ExportSettings,
});

function parseScope(value: string): ExportScope {
	if (value === "all") return { type: "all" };
	if (value.startsWith("series:")) return { type: "series", id: value.slice(7) };
	return { type: "book", id: value.slice(5) };
}

function ExportSettings() {
	const { showToast } = useToast();
	const { data: booksData } = queryHooks.useBooks();
	const { data: seriesList } = queryHooks.useSeriesList();
	const books = booksData?.books;
	const counts = queryHooks.useHighlightCounts(true);
	const hasNoHighlights = counts.data?.size === 0;

	const [selectValue, setSelectValue] = useState("all");
	const [format, setFormat] = useState<ExportFormat>("markdown");

	const exportMutation = useMutation({
		mutationFn: () => exportHighlights({ format, scope: parseScope(selectValue) }),
		onSuccess: (completed) => {
			if (completed) showToast("Highlights exported", "success");
		},
		onError: (err: Error) => showToast(err.message || "Export failed", "danger"),
	});

	return (
		<div className="bg-background">
			<PageHeader width="text" title="Backup & export" icon={Download} />
			<PageBody width="text">
				<div className="flex flex-col gap-4">
					<FullBackup bookCount={books?.length} />
					<RestoreBackup />
				</div>
				<Section
					title="Highlights only"
					subtitle="Markdown or CSV, for notes apps and spreadsheets."
					headerClassName="px-4"
				>
					{hasNoHighlights ? (
						<NoHighlights />
					) : (
						<ExportForm
							books={books}
							seriesList={seriesList}
							selectValue={selectValue}
							onSelectValue={setSelectValue}
							format={format}
							onFormat={setFormat}
							isExporting={exportMutation.isPending}
							canExport={!!counts.data}
							onExport={() => exportMutation.mutate()}
						/>
					)}
				</Section>
			</PageBody>
		</div>
	);
}

function FullBackup({ bookCount }: { bookCount: number | undefined }) {
	const job = useBackupJob();
	const { showToast } = useToast();
	const fail = (err: unknown) =>
		showToast(err instanceof Error && err.message ? err.message : "Backup failed", "danger");
	const start = () => {
		startBackup()
			.then(() => {
				const ended = getBackupJob();
				if (ended.status === "failed") showToast(ended.message || "Backup failed", "danger");
			})
			.catch(fail);
	};
	const deliver = () => {
		deliverBackup().catch(fail);
	};

	return (
		<Card
			title="Full backup"
			subtitle="Every book, highlight, note, bookmark, reading position, stat and setting in one zip file. Keep it in your own cloud."
			data-testid="full-backup"
		>
			<BackupState job={job} bookCount={bookCount} onStart={start} onDeliver={deliver} />
		</Card>
	);
}
const BACKUP_LINE = "m-0 text-sm";
const BACKUP_MUTED = `${BACKUP_LINE} text-muted-foreground`;
const BACKUP_ACTIONS = "flex flex-wrap gap-2";

function BackupState({
	job,
	bookCount,
	onStart,
	onDeliver,
}: {
	job: BackupJob;
	bookCount: number | undefined;
	onStart: () => void;
	onDeliver: () => void;
}) {
	if (job.status === "running") {
		const { book, books, bytes, fileShare = 0 } = job.progress;
		return (
			<div className="flex flex-col gap-2" role="status" data-testid="backup-running">
				<p className={BACKUP_LINE}>
					{books > 0
						? `Exporting… Book ${formatCount(Math.min(book + 1, books))} of ${formatCount(books)}`
						: "Exporting…"}
				</p>
				<Progress
					value={books > 0 ? ((book + fileShare) / books) * 100 : 0}
					aria-label="Backup progress"
				/>
				<div className="flex items-center justify-between gap-3">
					<p className={BACKUP_MUTED}>You can keep using the app.</p>
					<span className="text-muted-foreground text-sm tabular-nums">{formatBytes(bytes)}</span>
				</div>
				<div className={BACKUP_ACTIONS}>
					<CancelButton />
				</div>
			</div>
		);
	}
	if (job.status === "done") {
		return (
			<div className="flex flex-col gap-2" data-testid="backup-done">
				<p className={BACKUP_LINE}>
					{IS_WEB ? "Backup downloaded" : "Backup ready"} · {formatBytes(job.bytes)}
				</p>
				<p className={`${BACKUP_MUTED} break-all`}>{job.fileName}</p>
				{job.leftOut.length > 0 ? <LeftOutList lines={job.leftOut} /> : null}
				<div className={BACKUP_ACTIONS}>
					<Button onClick={onDeliver}>{IS_WEB ? "Download again" : "Save or share"}</Button>
					<Button variant="ghost" onClick={() => void resetBackup()}>
						New backup
					</Button>
				</div>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-2">
			{job.status === "failed" ? (
				<p className={`${BACKUP_LINE} text-destructive`}>Backup failed: {job.message}</p>
			) : (
				<p className={BACKUP_MUTED}>
					{bookCount === undefined
						? "\u00a0"
						: `${formatCount(bookCount)} ${bookCount === 1 ? "book" : "books"}`}
				</p>
			)}
			<div className={BACKUP_ACTIONS}>
				<Button
					wrapLabel
					className="max-w-full"
					onClick={onStart}
					disabled={bookCount === undefined}
				>
					<Archive />
					{job.status === "failed" ? "Try again" : "Export full backup"}
				</Button>
			</div>
		</div>
	);
}

/** Cancel takes effect between files of the archive, which can be a moment away on a large original. */
function CancelButton() {
	const [cancelling, setCancelling] = useState(false);
	return (
		<Button
			variant="outline"
			disabled={cancelling}
			onClick={() => {
				setCancelling(true);
				cancelBackup();
			}}
		>
			{cancelling ? <Loader2 className="animate-spin" /> : null}
			{cancelling ? "Cancelling…" : "Cancel"}
		</Button>
	);
}

function NoHighlights() {
	const navigate = useNavigate();
	return (
		<EmptyState
			icon={Highlighter}
			title="No highlights yet"
			data-testid="export-empty"
			action={
				<Button variant="outline" onClick={() => void navigate({ to: "/tabs/library" })}>
					Open library
				</Button>
			}
		>
			Select text while reading to highlight it, then export your highlights here.
		</EmptyState>
	);
}

function ExportForm({
	books,
	seriesList,
	selectValue,
	onSelectValue: setSelectValue,
	format,
	onFormat: setFormat,
	isExporting,
	canExport,
	onExport,
}: {
	books: { id: string; title: string }[] | undefined;
	seriesList: { id: string; title: string }[] | undefined;
	selectValue: string;
	onSelectValue: (value: string) => void;
	format: ExportFormat;
	onFormat: (format: ExportFormat) => void;
	isExporting: boolean;
	canExport: boolean;
	onExport: () => void;
}) {
	return (
		<>
			<SettingsSection title="Source">
				<SettingsRow stacked>
					<Select value={selectValue} onValueChange={setSelectValue}>
						<SelectTrigger id="export-scope" aria-label="Source">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value="all">All books</SelectItem>
							{books?.map((book) => (
								<SelectItem key={book.id} value={`book:${book.id}`}>
									{book.title}
								</SelectItem>
							))}
							{seriesList?.map((s) => (
								<SelectItem key={s.id} value={`series:${s.id}`}>
									{s.title}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</SettingsRow>
			</SettingsSection>

			<SettingsSection title="Format">
				<SettingsRow stacked>
					<RadioGroup
						value={format}
						onValueChange={(v) => setFormat(v as ExportFormat)}
						className="space-y-2"
					>
						<div className="flex items-center gap-3">
							<RadioGroupItem id="fmt-md" value="markdown" />
							<Label htmlFor="fmt-md">Markdown</Label>
						</div>
						<div className="flex items-center gap-3">
							<RadioGroupItem id="fmt-csv" value="csv" />
							<Label htmlFor="fmt-csv">CSV</Label>
						</div>
					</RadioGroup>
				</SettingsRow>
			</SettingsSection>

			<Button
				onClick={onExport}
				disabled={isExporting || !canExport}
				className="mt-6 w-full md:w-fit"
			>
				{isExporting ? <Loader2 className="animate-spin" /> : null}
				{isExporting ? "Exporting..." : "Export highlights"}
			</Button>
		</>
	);
}

const LEFT_OUT_REASON: Record<LeftOutReason, string> = {
	streamed: "streamed from your storage",
	not_here: "file not on this device",
	too_large: "too large for a backup",
	unreadable: "file could not be read",
};

function LeftOutList({ lines }: { lines: readonly LeftOutLine[] }) {
	const files = lines.reduce((sum, line) => sum + line.count, 0);
	return (
		<div className={BACKUP_LINE} data-testid="backup-left-out">
			<p className="m-0">
				{formatCount(files)} {files === 1 ? "file" : "files"} not included:
			</p>
			<ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0">
				{lines.map((line) => (
					<li key={`${line.reason}:${line.title}`} className="break-words">
						{line.title}
						{line.count > 1 ? ` (${line.count} copies)` : ""}
						<span className="text-muted-foreground"> · {LEFT_OUT_REASON[line.reason]}</span>
					</li>
				))}
			</ul>
		</div>
	);
}
