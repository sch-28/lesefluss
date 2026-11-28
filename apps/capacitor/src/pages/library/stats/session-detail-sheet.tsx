import { isMeasurableSitting, READING_MODES, type ReadingMode, wpmFrom } from "@lesefluss/core";
import { Button } from "@lesefluss/ui/button";
import { Input, InputHitArea } from "@lesefluss/ui/input";
import { SegmentedControl } from "@lesefluss/ui/segmented-control";
import { useId, useState } from "react";
import { formatCount } from "@/utils/format-number";
import { EntryDialog } from "../../../components/entry-dialog";
import { queryHooks } from "../../../services/db/hooks";
import type { Book, ReadingSession } from "../../../services/db/schema";
import { isPageBook, isReadInPages, pageCountOf, pageIndexAt } from "../../../services/page-books";
import { usePdfPages } from "../../../services/page-maps/use-pdf-pages";
import { formatClock, formatDate, shownDurationMs } from "../../../utils/date-utils";
import { formatPercent } from "../../../utils/format-percent";
import { MODE_BADGE_LABELS } from "./session-list";

const MAX_EDIT_MINUTES = 24 * 60;

export function sessionSpeedText(session: ReadingSession, isSkimmed: boolean): string {
	if (isSkimmed) return "Skimmed, not counted for speed";
	const wpm = isMeasurableSitting(session) ? wpmFrom(session.wordsRead, session.durationMs) : null;
	return wpm !== null ? `${wpm} wpm` : "Not measured";
}

/** Whole minutes in 1..24h, or null for anything else. */
export function parseEditMinutes(text: string): number | null {
	if (!/^\d+$/.test(text.trim())) return null;
	const minutes = Number(text);
	return minutes >= 1 && minutes <= MAX_EDIT_MINUTES ? minutes : null;
}

type Props = {
	session: ReadingSession | null;
	book: Book | null;
	isSkimmed: boolean;
	onClose: () => void;
	onDelete: (session: ReadingSession) => void;
};

export function SessionDetailSheet({ session, book, isSkimmed, onClose, onDelete }: Props) {
	return (
		<EntryDialog
			open={session !== null}
			onOpenChange={(open) => !open && onClose()}
			title={book?.title ?? "Session"}
			focusesField={false}
		>
			{session && (
				<SessionDetailForm
					key={session.id}
					session={session}
					book={book}
					isSkimmed={isSkimmed}
					onClose={onClose}
					onDelete={onDelete}
				/>
			)}
		</EntryDialog>
	);
}

function SessionDetailForm({
	session,
	book,
	isSkimmed,
	onClose,
	onDelete,
}: Omit<Props, "session"> & { session: ReadingSession }) {
	const update = queryHooks.useUpdateReadingSession();
	const durationId = useId();
	// Floored like the list's "1 min", so the field shows the figure the row does (LESE-310).
	const shownMinutes = Math.max(1, shownDurationMs(session.durationMs) / 60_000);
	const [minutesText, setMinutesText] = useState(String(shownMinutes));
	const [mode, setMode] = useState<ReadingMode>(session.mode);
	const minutes = parseEditMinutes(minutesText);
	const durationMs = minutes === null ? null : minutes * 60_000;
	const durationChanged = minutes !== null && minutes !== shownMinutes;
	const isDirty = durationChanged || mode !== session.mode;

	const wordCount = book?.wordCount ?? 0;
	const isPages = book !== null && isReadInPages(book, session);
	const pdfPages = usePdfPages(book);
	const pageOf =
		book !== null && isPageBook(book)
			? (position: number) => pageIndexAt(position, pageCountOf(book))
			: pdfPages?.pageOf;
	const range =
		wordCount <= 0
			? null
			: isPages && pageOf
				? `Page ${pageOf(session.startWord) + 1} → Page ${pageOf(session.endWord) + 1}`
				: `${formatPercent((session.startWord / wordCount) * 100)} → ${formatPercent((session.endWord / wordCount) * 100)}`;
	const date = formatDate(session.startedAt);

	function save() {
		if (durationMs === null) return;
		update.mutate(
			{ id: session.id, edit: { ...(durationChanged ? { durationMs } : {}), mode } },
			{ onSuccess: onClose },
		);
	}

	return (
		<>
			<dl className="m-0 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
				<Fact label="Time" value={`${date}, ${formatClock(session.startedAt)}`} />
				{!isPages && <Fact label="Words" value={formatCount(session.wordsRead)} />}
				{!isPages && <Fact label="Speed" value={sessionSpeedText(session, isSkimmed)} />}
				{range && <Fact label="Position" value={range} />}
			</dl>

			<div className="flex flex-col gap-1 text-sm">
				<label htmlFor={durationId} className="font-medium">
					Duration (minutes)
				</label>
				<InputHitArea>
					<Input
						id={durationId}
						inputMode="numeric"
						value={minutesText}
						onChange={(e) => setMinutesText(e.target.value)}
						aria-invalid={minutes === null}
					/>
				</InputHitArea>
			</div>

			{/* A sitting read in pages has no other mode to correct it to. */}
			{!isPages && (
				<fieldset className="m-0 flex flex-col gap-1 border-0 p-0 text-sm">
					<legend className="mb-1 font-medium">Mode</legend>
					<SegmentedControl
						aria-label="Mode"
						value={mode}
						onValueChange={setMode}
						options={READING_MODES.map((m) => ({ value: m, label: MODE_BADGE_LABELS[m] }))}
					/>
				</fieldset>
			)}

			<div className="flex gap-2 pt-1">
				<Button
					variant="destructive"
					onClick={() => {
						onClose();
						onDelete(session);
					}}
				>
					Delete
				</Button>
				<Button
					className="ml-auto"
					disabled={!isDirty || durationMs === null || update.isPending}
					onClick={save}
				>
					Save
				</Button>
			</div>
		</>
	);
}

function Fact({ label, value }: { label: string; value: string }) {
	return (
		<div className="min-w-0">
			<dt className="text-muted-foreground text-xs">{label}</dt>
			<dd className="m-0 truncate tabular-nums">{value}</dd>
		</div>
	);
}
