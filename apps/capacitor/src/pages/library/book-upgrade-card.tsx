import { BOOK_FORMAT_IMPORTER_VERSION, IMPORTER_VERSION } from "@lesefluss/book-import";
import { Button } from "@lesefluss/ui/button";
import { useQuery } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { Card } from "@/components/card";
import { ReservedCard } from "@/components/reserved-card";
import { SheetOrDialog } from "@/components/sheet-or-dialog";
import { formatCount } from "@/utils/format-number";
import {
	type ContentsRefusal,
	cachedMissingContentsOf,
	cachedMissingWordsOf,
	canReimport,
	canRetokenize,
	missingContentsOf,
	missingWordsOf,
	type ReimportRefusal,
	type ReimportStage,
	type RetokenizeRefusal,
	type RetokenizeStage,
	rebuildContents,
	reimportBook,
	retokenizeBook,
} from "../../services/book-upgrade";
import { queryHooks } from "../../services/db/hooks";
import { bookKeys } from "../../services/db/hooks/query-keys";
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

/** A current import whose Contents an older importer built may lack entries its original names. */
function checksContents(book: Book): boolean {
	return (
		isNewReaderOn() &&
		canReimport(book) &&
		(book.importerVersion ?? IMPORTER_VERSION) >= BOOK_FORMAT_IMPORTER_VERSION
	);
}

/** Only the owner's version 1 book can miss words version 2 counts. */
function checksMissingWords(book: Book): boolean {
	return isNewReaderOn() && canRetokenize(book);
}

// The card's loaded height at phone width; a wider page wraps its text in fewer lines.
const CARD_HEIGHT = 172;

const STAGE_TEXT: Record<ReimportStage | RetokenizeStage, string> = {
	reading: "Reading the original…",
	matching: "Matching your words to the new text…",
	counting: "Counting the words again…",
	saving: "Saving the new text…",
};

type Refusal = ReimportRefusal | RetokenizeRefusal | ContentsRefusal;

function refusalText(reason: Refusal): string {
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
			return "This book's text isn't in the cloud (too large to sync, or no room left), so it can't be changed yet.";
		case "revision-taken":
			return "Another device changed this book meanwhile. Let it sync, then try again.";
		case "reader-open":
			return "Close the book in the reader, then try again.";
		case "not-owner":
			return "Only the person who added this book can change it.";
		case "no-original":
		case "unreadable":
			return "The original file couldn't be read.";
		case "not-eligible":
			return "No symbols are missing from this book anymore.";
		case "too-many-changes":
			return "Too many symbols are missing to add them back in one go.";
		case "check-later":
			return "Couldn't check this book yet. Try again in a moment.";
		case "unknown":
			return "Something went wrong. If the change went through, it arrives with the next sync.";
		default:
			return "The server didn't take the new text. Nothing was changed.";
	}
}

const wordsText = (n: number) => `${formatCount(n)} ${n === 1 ? "word" : "words"}`;
const wordsWere = (n: number) => `${wordsText(n)} ${n === 1 ? "was" : "were"}`;

type Outcome<R> = { ok: true; text: string } | { ok: false; reason: R };

type Fix<S extends string, R extends string> = {
	title: string;
	action: string;
	doneTitle: string;
	firstStage: S;
	explanation: React.ReactNode;
	/** The words or their numbering change, which apps before 3.0 cannot follow. */
	isNewText: boolean;
	run: (onStage: (stage: S) => void) => Promise<Outcome<R>>;
};

type Phase<S, R> =
	| { kind: "confirm" }
	| { kind: "running"; stage: S }
	| { kind: "refused"; reason: R };

function useMissingWords(book: Book, enabled: boolean) {
	const { data: content, isPending: isLoadingContent } = queryHooks.useBookContent(book.id);
	const query = useQuery({
		queryKey: [
			...bookKeys.content(book.id),
			"missing-words",
			book.contentRev,
			book.wordCount,
			book.size,
		],
		queryFn: () => missingWordsOf(book, content?.content ?? ""),
		initialData: () => cachedMissingWordsOf(book) ?? undefined,
		enabled: enabled && !!content,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	const isCounting = !!content && query.isPending;
	const isKnown = query.data !== undefined;
	return {
		missing: query.data ?? 0,
		isPending: enabled && !isKnown && (isLoadingContent || isCounting),
	};
}

function reimportFix(book: Book): Fix<ReimportStage, ReimportRefusal> {
	return {
		title: "Upgrade book",
		action: "Upgrade",
		doneTitle: "Book upgraded",
		firstStage: "reading",
		explanation:
			"Missing text comes back. Your position, highlights and notes stay on their words, and your reading device gets the new text on its next connect.",
		isNewText: true,
		run: async (onStage) => {
			const result = await reimportBook(book.id, { onStage });
			if (!result.ok) return result;
			// Not the offer's skipped count: a fresh import also splits and joins words differently.
			const gained = result.wordsAfter - result.wordsBefore;
			return {
				ok: true,
				text:
					gained > 0
						? `Upgraded: the book now has ${wordsText(gained)} more than before.`
						: "Upgraded to the current import.",
			};
		},
	};
}

function retokenizeFix(book: Book): Fix<RetokenizeStage, RetokenizeRefusal> {
	return {
		title: "Add missing symbols",
		action: "Add symbols",
		doneTitle: "Symbols added",
		firstStage: "counting",
		explanation:
			"The text stays as it is: its words are counted again, with the symbols and letters in. Your position, highlights and notes stay on their words, and your reading device gets the new text on its next connect.",
		isNewText: true,
		run: async (onStage) => {
			const result = await retokenizeBook(book.id, { onStage });
			if (!result.ok) return result;
			return { ok: true, text: `Added ${wordsText(result.missingBefore)} back.` };
		},
	};
}

function contentsFix(book: Book): Fix<ReimportStage, ContentsRefusal> {
	return {
		title: "Upgrade book",
		action: "Upgrade",
		doneTitle: "Book upgraded",
		firstStage: "reading",
		explanation:
			"Contents is built again from the original. The text, your position, highlights and notes stay exactly as they are.",
		isNewText: false,
		run: async () => {
			const result = await rebuildContents(book.id);
			if (!result.ok) return result;
			return {
				ok: true,
				text: `Upgraded: Contents now lists ${formatCount(result.added)} more ${
					result.added === 1 ? "entry" : "entries"
				}.`,
			};
		},
	};
}

function useMissingContents(book: Book, enabled: boolean) {
	const query = useQuery({
		queryKey: [...bookKeys.content(book.id), "missing-contents", book.contentRev],
		queryFn: () => missingContentsOf(book.id),
		initialData: () => cachedMissingContentsOf(book) ?? undefined,
		enabled,
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
	});
	return { missing: query.data ?? 0, isPending: enabled && query.isPending };
}

function FixOffer<S extends string, R extends string>({
	fix,
	cardTitle,
	children,
	onDone,
}: {
	fix: Fix<S, R>;
	cardTitle: string;
	children: React.ReactNode;
	onDone: (done: { title: string; text: string }) => void;
}) {
	const [phase, setPhase] = useState<Phase<S, R> | null>(null);
	const isRunning = phase?.kind === "running";

	const start = async () => {
		setPhase({ kind: "running", stage: fix.firstStage });
		const result: Outcome<R | "unknown"> = await fix
			.run((stage) => setPhase({ kind: "running", stage }))
			.catch(() => ({ ok: false, reason: "unknown" }));
		if (result.ok) {
			setPhase(null);
			onDone({ title: fix.doneTitle, text: result.text });
		} else setPhase({ kind: "refused", reason: result.reason as R });
	};

	return (
		<>
			<Card title={cardTitle} className="mt-4">
				{children}
				<div>
					<Button size="sm" onClick={() => setPhase({ kind: "confirm" })}>
						{fix.title}
					</Button>
				</div>
			</Card>
			<SheetOrDialog
				open={phase !== null}
				onOpenChange={(open) => !open && !isRunning && setPhase(null)}
				dismissible={!isRunning}
				title={fix.title}
			>
				<div className="flex flex-col gap-3 px-4 pb-6 text-sm leading-relaxed">
					{phase?.kind === "refused" ? (
						<p className="m-0" role="alert">
							{refusalText(phase.reason as Refusal)}
						</p>
					) : (
						<>
							<p className="m-0">{fix.explanation}</p>
							{fix.isNewText && (
								<p className="m-0 text-warning">
									Older Lesefluss apps (2.x) stop showing this book until they are updated. Readers
									of your shared copies get the new text too.
								</p>
							)}
						</>
					)}
					{isRunning && (
						<p className="m-0 flex items-center gap-2 text-muted-foreground" role="status">
							<Loader2 className="size-4 animate-spin" aria-hidden />
							{STAGE_TEXT[phase.stage as ReimportStage | RetokenizeStage]}
						</p>
					)}
					<div className="mt-2 flex flex-col gap-2 md:pointer-fine:flex-row-reverse md:pointer-fine:self-end">
						{phase?.kind !== "refused" && (
							<Button disabled={isRunning} onClick={() => void start()}>
								{fix.action}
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

const BODY = "m-0 text-muted-foreground text-sm leading-relaxed";

/**
 * The owner's fixes for a book's stored text: Upgrade book from a kept
 * original, else adding back the words tokenizer version 1 dropped. Nothing
 * changes before the owner confirms.
 */
export function BookUpgradeCard({ book }: { book: Book }) {
	const [done, setDone] = useState<{ title: string; text: string } | null>(null);
	const upgrades = offersReimport(book);
	const checks = checksMissingWords(book);
	const { missing, isPending } = useMissingWords(book, checks && !done);
	const contents = useMissingContents(book, checksContents(book) && !done);

	if (done) {
		return (
			<Card title={done.title} className="mt-4">
				<p className="m-0 text-muted-foreground text-sm" role="status">
					{done.text}
				</p>
			</Card>
		);
	}
	if (!upgrades && !checks && !checksContents(book)) return null;

	return (
		<ReservedCard isPending={isPending || contents.isPending} height={CARD_HEIGHT} className="mt-4">
			{upgrades ? (
				<FixOffer
					fix={reimportFix(book)}
					cardTitle="A better version of this book is available"
					onDone={setDone}
				>
					<p className={BODY}>
						Import it again from the original: text the old import missed, tables and footnotes come
						back.
					</p>
					{missing > 0 && (
						<p className={BODY}>
							{wordsWere(missing)} skipped when it was added: symbols or non-Latin letters.
						</p>
					)}
				</FixOffer>
			) : contents.missing > 0 ? (
				<FixOffer
					fix={contentsFix(book)}
					cardTitle="A better version of this book is available"
					onDone={setDone}
				>
					<p className={BODY}>
						Contents misses {formatCount(contents.missing)}{" "}
						{contents.missing === 1 ? "entry" : "entries"} the original names. Upgrade adds them
						without changing the text.
					</p>
				</FixOffer>
			) : missing > 0 ? (
				<FixOffer fix={retokenizeFix(book)} cardTitle="Symbols missing" onDone={setDone}>
					<p className={BODY}>
						{wordsWere(missing)} skipped when this book was added: symbols such as & or %, and
						letters outside the Latin alphabet.
					</p>
				</FixOffer>
			) : null}
		</ReservedCard>
	);
}
