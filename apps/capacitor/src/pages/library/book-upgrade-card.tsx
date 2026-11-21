import { BOOK_FORMAT_IMPORTER_VERSION, IMPORTER_VERSION } from "@lesefluss/book-import";
import { Button } from "@lesefluss/ui/button";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { Card } from "@/components/card";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import { formatCount } from "@/utils/format-number";
import {
	canReimport,
	type ReimportRefusal,
	type ReimportResult,
	type ReimportStage,
	reimportBook,
} from "../../services/book-upgrade";
import type { Book } from "../../services/db/schema";
import { isNewReaderOn } from "../../services/reader-labs";

/** Upgrade book is the owner's, on a book an older importer made from an original kept here. */
export function offersReimport(book: Book): boolean {
	return (
		isNewReaderOn() &&
		canReimport(book) &&
		(book.importerVersion ?? IMPORTER_VERSION) < BOOK_FORMAT_IMPORTER_VERSION
	);
}

const STAGE_TEXT: Record<ReimportStage, string> = {
	reading: "Reading the original…",
	matching: "Matching your words to the new text…",
	saving: "Saving the new text…",
};

function reimportRefusalText(reason: ReimportRefusal): string {
	switch (reason) {
		case "too-different":
			return "This edition differs too much from the one you are reading. Import it as a new book instead.";
		case "shared-text":
			return "This edition differs too much from the text your shared copies read. Import it as a new book instead.";
		case "quota":
			return "Not enough cloud storage for the new text. Free some up, then try again.";
		case "offline":
			return "Couldn't reach the server. Try again when you're online.";
		case "not-synced":
			return "This book's text isn't in the cloud (too large to sync, or no room left), so it can't be upgraded yet.";
		case "revision-taken":
			return "Another device changed this book meanwhile. Let it sync, then try again.";
		case "reader-open":
			return "Close the book in the reader, then try again.";
		case "not-owner":
			return "Only the person who added this book can upgrade it.";
		case "no-original":
		case "unreadable":
			return "The original file couldn't be read.";
		case "check-later":
			return "Couldn't check this book yet. Try again in a moment.";
		case "unknown":
			return "Something went wrong. If the change went through, it arrives with the next sync.";
		default:
			return "The server didn't take the new text. Nothing was changed.";
	}
}

type Phase =
	| { kind: "confirm" }
	| { kind: "running"; stage: ReimportStage }
	| { kind: "refused"; reason: ReimportRefusal };

function resultText(result: Extract<ReimportResult, { ok: true }>): string {
	const gained = result.wordsAfter - result.wordsBefore;
	if (gained > 0) return `Upgraded: ${formatCount(gained)} words came back.`;
	return "Upgraded to the current import.";
}

export function BookUpgradeCard({ book }: { book: Book }) {
	const [phase, setPhase] = useState<Phase | null>(null);
	const [done, setDone] = useState<string | null>(null);
	const isRunning = phase?.kind === "running";

	const upgrade = async () => {
		setPhase({ kind: "running", stage: "reading" });
		const result: ReimportResult = await reimportBook(book.id, {
			onStage: (stage) => setPhase({ kind: "running", stage }),
		}).catch(() => ({ ok: false, reason: "unknown" }));
		if (result.ok) {
			setPhase(null);
			setDone(resultText(result));
		} else setPhase({ kind: "refused", reason: result.reason });
	};

	if (done) {
		return (
			<Card title="Book upgraded">
				<p className="m-0 text-muted-foreground text-sm" role="status">
					{done}
				</p>
			</Card>
		);
	}
	if (!offersReimport(book)) return null;

	return (
		<>
			<Card title="A better version of this book is available">
				<p className="m-0 text-muted-foreground text-sm leading-relaxed">
					Import it again from the original: text the old import missed, tables and footnotes come
					back.
				</p>
				<div>
					<Button size="sm" onClick={() => setPhase({ kind: "confirm" })}>
						Upgrade book
					</Button>
				</div>
			</Card>
			<SheetOrDialog
				open={phase !== null}
				onOpenChange={(open) => !open && !isRunning && setPhase(null)}
				dismissible={!isRunning}
				title="Upgrade book"
			>
				<div className="flex flex-col gap-3 px-4 pb-6 text-sm leading-relaxed">
					{phase?.kind === "refused" ? (
						<p className="m-0" role="alert">
							{reimportRefusalText(phase.reason)}
						</p>
					) : (
						<>
							<p className="m-0">
								Missing text comes back. Your position, highlights and notes stay on their words,
								and your reading device gets the new text on its next connect.
							</p>
							<p className="m-0 text-warning">
								Older Lesefluss apps (2.x) stop showing this book until they are updated. Readers of
								your shared copies get the new text too.
							</p>
						</>
					)}
					{isRunning && (
						<p className="m-0 flex items-center gap-2 text-muted-foreground" role="status">
							<Loader2 className="size-4 animate-spin" aria-hidden />
							{STAGE_TEXT[phase.stage]}
						</p>
					)}
					<div className="mt-2 flex flex-col gap-2">
						{phase?.kind !== "refused" && (
							<Button disabled={isRunning} onClick={() => void upgrade()}>
								Upgrade
							</Button>
						)}
						<Button variant="outline" disabled={isRunning} onClick={() => setPhase(null)}>
							{phase?.kind === "refused" ? "Close" : "Cancel"}
						</Button>
					</div>
				</div>
			</SheetOrDialog>
		</>
	);
}
