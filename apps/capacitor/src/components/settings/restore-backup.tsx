import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { useNavigate } from "@tanstack/react-router";
import { ArchiveRestore, Loader2 } from "lucide-react";
import type React from "react";
import { useEffect, useRef } from "react";
import { CARD_TILE, Card } from "@/components/card";
import { useToast } from "@/components/toast";
import {
	openBackupFile,
	pickBackupFile,
	type RestorePreview,
	type RestoreSummary,
	resetRestore,
	runRestore,
	useRestoreJob,
} from "@/services/backup/restore";
import { formatDate } from "@/utils/date-utils";
import { formatBytes } from "@/utils/format-bytes";
import { formatCount } from "@/utils/format-number";

const LINE = "m-0 text-sm";
const MUTED = `${LINE} text-muted-foreground`;
const ACTIONS = "flex flex-wrap gap-2";

function Counts({ rows, testId }: { rows: [string, number][]; testId: string }) {
	return (
		<dl className={`${CARD_TILE} m-0 flex flex-col gap-2`} data-testid={testId}>
			{rows.map(([label, value]) => (
				<div key={label} className="flex items-baseline justify-between gap-3 text-sm">
					<dt className="text-muted-foreground">{label}</dt>
					<dd className="m-0 tabular-nums">{formatCount(value)}</dd>
				</div>
			))}
		</dl>
	);
}

function FileLine({ preview }: { preview: RestorePreview }) {
	return (
		<div className="flex flex-col gap-1">
			<p className={`${LINE} break-all font-medium`}>{preview.fileName}</p>
			<p className={MUTED}>
				Made {formatDate(preview.exportedAt)} · {formatBytes(preview.bytes)}
			</p>
		</div>
	);
}

function previewRows(preview: RestorePreview): [string, number][] {
	const rows: [string, number][] = [
		["Books in the backup", preview.books],
		["New to this library", preview.newBooks],
		["Highlights", preview.highlights],
		["Reading sessions", preview.sessions],
	];
	return rows.filter(([, value]) => value > 0);
}

function summaryRows(summary: RestoreSummary): [string, number][] {
	const rows: [string, number][] = [
		["Books added", summary.booksAdded],
		["Chapters added", summary.chaptersAdded],
		["Books updated", summary.booksUpdated],
		["Positions updated", summary.positionsUpdated],
		["Highlights added", summary.highlightsAdded],
		["Highlights updated", summary.highlightsUpdated],
		["Glossary entries added", summary.glossaryAdded],
		["Glossary entries updated", summary.glossaryUpdated],
		["Reading sessions added", summary.sessionsAdded],
		["Reading sessions updated", summary.sessionsUpdated],
		["Other items restored", summary.otherRestored],
		["Original files restored", summary.originalsRestored],
		["Kept because newer here", summary.keptNewer],
		["Books at another version here, not restored", summary.heldBack],
		["Deleted here, not restored", summary.deletedHere],
		["Damaged in the backup, skipped", summary.booksSkipped],
		["Invalid items in the backup, skipped", summary.rejected],
		["Pictures not restored", summary.imagesFailed],
		["Original files not restored", summary.originalsFailed],
	];
	return rows.filter(([, value]) => value > 0);
}

/** Pick, confirm, summary: a restore merges into the library and never removes anything. */
export function RestoreBackup() {
	const job = useRestoreJob();
	const navigate = useNavigate();
	const { showToast } = useToast();
	const stepRef = useRef<HTMLDivElement>(null);

	// The confirm and the summary grow the card below the fold, under the tab bar on a short screen.
	useEffect(() => {
		if (job.status === "picked" || job.status === "done") {
			stepRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
		}
	}, [job.status]);

	const pick = () => {
		pickBackupFile()
			.then((file) => (file ? openBackupFile(file) : undefined))
			.catch(() => showToast("Could not open the file", "danger"));
	};

	let body: React.ReactNode;
	if (job.status === "opening") {
		body = (
			<p className={`${MUTED} flex items-center gap-2`} role="status">
				<Loader2 className="size-4 animate-spin" />
				Reading {job.fileName}…
			</p>
		);
	} else if (job.status === "picked") {
		body = (
			<>
				<FileLine preview={job.preview} />
				{previewRows(job.preview).length > 0 ? (
					<Counts rows={previewRows(job.preview)} testId="restore-preview" />
				) : null}
				<p className="m-0 rounded-lg border border-success/45 bg-success/15 p-3 text-sm">
					This adds and updates. Nothing is removed. Where this device has newer data, the newer
					data is kept. Books deleted here are skipped. The backup's settings are adopted when they
					are newer or this library is empty.
				</p>
				<div className={ACTIONS}>
					<Button onClick={() => void runRestore()}>Restore</Button>
					<Button variant="ghost" onClick={resetRestore}>
						Cancel
					</Button>
				</div>
			</>
		);
	} else if (job.status === "running") {
		const { book, books } = job;
		body = (
			<div className="flex flex-col gap-2" role="status" data-testid="restore-running">
				<FileLine preview={job.preview} />
				<p className={LINE}>Restoring…</p>
				<Progress value={books > 0 ? (book / books) * 100 : 0} aria-label="Restore progress" />
			</div>
		);
	} else if (job.status === "done") {
		const rows = summaryRows(job.summary);
		const {
			settingsRestored,
			originalsNotKept,
			heldBackTitles,
			approximateTitles,
			originalsFailedTitles,
		} = job.summary;
		body = (
			<>
				<div className="flex flex-col gap-1">
					<p className={`${LINE} font-medium`}>Restore finished</p>
					<p className={`${MUTED} break-all`}>From {job.summary.fileName}</p>
				</div>
				{rows.length > 0 ? <Counts rows={rows} testId="restore-summary" /> : null}
				{heldBackTitles.length > 0 ? (
					<p className={MUTED} data-testid="restore-held-back">
						Not restored onto the text this library holds of them: {heldBackTitles.join(", ")}. The
						backup still holds their position and highlights.
					</p>
				) : null}
				{approximateTitles.length > 0 ? (
					<p className={MUTED} data-testid="restore-approximate">
						This library holds another text of {approximateTitles.join(", ")}. A position, highlight
						or bookmark of the backup whose words it lacks was placed at the nearest words.
					</p>
				) : null}
				{originalsFailedTitles.length > 0 ? (
					<p className={MUTED} data-testid="restore-originals-failed">
						Original files not restored: {originalsFailedTitles.join(", ")}. The books are in your
						library without them.
					</p>
				) : null}
				{settingsRestored ? <p className={MUTED}>Settings restored from the backup.</p> : null}
				{originalsNotKept > 0 ? (
					<p className={MUTED}>
						The backup also holds the original book files. The web app reads books without them, so
						they stay in the backup.
					</p>
				) : null}
				{rows.length === 0 && !settingsRestored ? (
					<p className={MUTED} data-testid="restore-summary">
						This library already had everything in the backup.
					</p>
				) : null}
				<div className={ACTIONS}>
					<Button
						onClick={() => {
							resetRestore();
							void navigate({ to: "/tabs/library" });
						}}
					>
						Go to library
					</Button>
					<Button variant="ghost" onClick={resetRestore}>
						Done
					</Button>
				</div>
			</>
		);
	} else {
		body = (
			<>
				{job.status === "failed" ? (
					<p className={`${LINE} text-destructive`}>{job.message}</p>
				) : null}
				<div className={ACTIONS}>
					<Button variant="outline" wrapLabel className="max-w-full" onClick={pick}>
						<ArchiveRestore />
						Choose backup file…
					</Button>
				</div>
			</>
		);
	}

	return (
		<Card
			title="Restore from backup"
			subtitle="Choose a Lesefluss backup zip. Restoring adds books and data from the backup and updates older entries. Nothing in your library is removed."
			data-testid="restore-backup"
		>
			<div ref={stepRef} className="flex scroll-mb-24 flex-col gap-3">
				{body}
			</div>
		</Card>
	);
}
