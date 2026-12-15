import type { OriginalListResponse } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Progress } from "@lesefluss/ui/progress";
import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { LIST_ROW, LIST_ROW_LABEL, LIST_ROW_VALUE } from "@/components/list-row";
import { SettingsSection } from "@/components/settings/settings-section";
import { toast } from "@/components/toast";
import { useUndoableDelete } from "@/pages/library/stats/use-undoable-delete";
import {
	useCloudStorage,
	useRemoveTextOriginals,
	useStopSyncingFile,
	useSyncedFiles,
} from "@/services/db/hooks/use-cloud-storage";
import { formatBytes } from "@/utils/format-bytes";
import { formatPercent } from "@/utils/format-percent";

const NEARLY_FULL = 0.9;

export function CloudStorageSection() {
	const { data } = useCloudStorage();
	const cachedQuota = data?.quota;
	const { data: synced } = useSyncedFiles(Boolean(cachedQuota));
	// Unknown until a pull or a refused push from a server that reports it.
	if (!cachedQuota) return null;
	// The list's numbers are the server's own, fresher than the last pull's.
	const quota = synced ?? cachedQuota;
	// Until the server answers, the last list keeps the section at its final height.
	const files = synced ?? data.syncedFiles;
	const notBackedUp = data.notBackedUp;
	const share = Math.min(1, quota.usedBytes / quota.quotaBytes);
	const usage = `${formatBytes(quota.usedBytes)} of ${formatBytes(quota.quotaBytes)} used`;
	const indicatorClassName =
		notBackedUp.length > 0 ? "bg-destructive" : share >= NEARLY_FULL ? "bg-warning" : undefined;

	return (
		<SettingsSection title="Space">
			<div className="space-y-2 px-4 py-3">
				<div className="flex justify-between text-sm">
					<span className="text-foreground">{usage}</span>
					{/* Floored: an account with room left must never read 100%. */}
					<span className="text-muted-foreground">{formatPercent(Math.floor(share * 100))}</span>
				</div>
				<Progress
					value={share * 100}
					indicatorClassName={indicatorClassName}
					aria-label="Lesefluss cloud space used"
					aria-valuetext={usage}
				/>
				{files && files.originalBytes > 0 && <UsageSplit files={files} />}
			</div>
			{files && <TextOriginals files={files} />}
			{files && <SyncedFiles files={files.files.filter((file) => !file.yields)} />}
			{notBackedUp.length > 0 && (
				<div className="border-border border-t py-3">
					<div className="px-4 font-medium text-destructive text-sm">
						Not backed up ({notBackedUp.length})
					</div>
					<p className="mt-1 px-4 text-muted-foreground text-xs">
						These books stay on this device only. To make room, delete books that are already backed
						up; these upload on the next sync once they fit.
					</p>
					<ul className="mt-2">
						{notBackedUp.map((book) => (
							<li key={book.id}>
								<Link
									to="/tabs/library/book/$id"
									params={{ id: book.id }}
									className="flex items-center justify-between gap-2 px-4 py-2 text-foreground text-sm hover:bg-accent"
								>
									<span className="min-w-0 break-words">{book.title}</span>
									<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
								</Link>
							</li>
						))}
					</ul>
				</div>
			)}
		</SettingsSection>
	);
}

function UsageSplit({ files }: { files: OriginalListResponse }) {
	const textBytes = files.textOriginalBytes ?? 0;
	const parts = [
		`Books and covers ${formatBytes(Math.max(0, files.usedBytes - files.originalBytes))}`,
		files.originalBytes > textBytes && `Book files ${formatBytes(files.originalBytes - textBytes)}`,
		textBytes > 0 && `Originals ${formatBytes(textBytes)}`,
	].filter(Boolean);
	return <p className="text-muted-foreground text-xs">{parts.join(" · ")}</p>;
}

const ALL_TEXT_ORIGINALS = "text-originals";

/** Text books' originals are kept unasked, so they go all at once, with an Undo like a single file. */
function TextOriginals({ files }: { files: OriginalListResponse }) {
	const remove = useRemoveTextOriginals();
	const { hidden, deleteLater } = useUndoableDelete(async () => {
		try {
			await remove.mutateAsync();
		} catch (error) {
			toast.error("Could not remove the originals. Try again.");
			throw error;
		}
	});
	const bytes = files.textOriginalBytes ?? 0;
	// Per size, so originals sent after a removal show again.
	const id = `${ALL_TEXT_ORIGINALS}:${bytes}`;
	if (bytes === 0 || hidden.has(id)) return null;
	return (
		<div className="border-border border-t py-3">
			<div className={LIST_ROW}>
				<span className={`${LIST_ROW_LABEL} min-w-0 flex-1`}>Originals</span>
				<span className={`${LIST_ROW_VALUE} shrink-0 text-muted-foreground`}>
					{formatBytes(bytes)}
				</span>
				<Button
					variant="outline"
					size="sm"
					aria-label="Remove all originals"
					onClick={() => {
						const undo = deleteLater([id]);
						toast.success("Removed the originals", {
							action: { label: "Undo", onClick: undo },
						});
					}}
				>
					Remove all
				</Button>
			</div>
			<p className="mt-1 px-4 text-muted-foreground text-xs">
				The EPUB, TXT and other files your text books came from, so any of your devices can download
				them. They are removed first when space runs low; your books stay readable, and removing
				keeps them on the devices that have them.
			</p>
		</div>
	);
}

/** Removing hides the row at once and asks the server only when the Undo window closes. */
function SyncedFiles({ files }: { files: OriginalListResponse["files"] }) {
	const stop = useStopSyncingFile();
	const { hidden, deleteLater } = useUndoableDelete(async ([sha256]) => {
		try {
			await stop.mutateAsync(sha256);
		} catch (error) {
			toast.error("Could not remove the file from Lesefluss cloud. Try again.");
			throw error;
		}
	});
	const shown = files.filter((file) => !hidden.has(file.sha256));
	if (shown.length === 0) return null;
	return (
		<div className="border-border border-t py-3">
			<div className="px-4 font-medium text-foreground text-sm">Book files</div>
			<ul className="mt-1">
				{shown.map((file) => (
					<li key={file.sha256} className={LIST_ROW}>
						<span className={`${LIST_ROW_LABEL} min-w-0 flex-1 break-words`}>{file.title}</span>
						<span className={`${LIST_ROW_VALUE} shrink-0 text-muted-foreground`}>
							{formatBytes(file.bytes)}
						</span>
						<Button
							variant="outline"
							size="sm"
							aria-label={`Remove ${file.title} from Lesefluss cloud`}
							onClick={() => {
								const undo = deleteLater([file.sha256]);
								toast.success(`Removed "${file.title}" from Lesefluss cloud`, {
									action: { label: "Undo", onClick: undo },
								});
							}}
						>
							Remove
						</Button>
					</li>
				))}
			</ul>
			<p className="mt-1 px-4 text-muted-foreground text-xs">
				Removing keeps the file on the devices that have it.
			</p>
		</div>
	);
}
