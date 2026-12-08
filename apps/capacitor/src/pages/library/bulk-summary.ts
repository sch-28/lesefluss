/**
 * What a finished bulk action says to the reader.
 *
 * Pure so the pluralisation and the partial-failure wording are testable; the
 * page only decides whether to toast it or open a dialog.
 */

import type { BulkOutcome } from "../../services/db/hooks/use-bulk-books";
import { chapterCountLabel } from "../../services/serial-scrapers/labels";

/** Items listed in full before collapsing into a count. */
export const MAX_LISTED = 5;

export type BulkSummary = {
	headline: string;
	/** Absent on a clean run, which needs no explaining. */
	detail?: string;
	hasFailures: boolean;
};

/** "1 book" / "12 books". Also used for the sheet and dialog titles. */
export function bookCount(count: number): string {
	return count === 1 ? "1 book" : `${count} books`;
}

function verb(kind: BulkOutcome["kind"]): string {
	return kind === "delete" ? "Deleted" : "Updated";
}

function failedVerb(kind: BulkOutcome["kind"]): string {
	return kind === "delete" ? "delete" : "update";
}

/** One per line, truncated to a glanceable few. */
function briefList(lines: readonly string[]): string {
	const listed = lines.slice(0, MAX_LISTED);
	const rest = lines.length - listed.length;
	return rest > 0 ? [...listed, `and ${rest} more`].join("\n") : listed.join("\n");
}

function listFailures(failures: BulkOutcome["failures"]): string {
	return briefList(failures.map((failure) => `"${failure.title}" — ${failure.reason}`));
}

/** "2 books", "1 series", "2 books and 1 series". */
function itemCount(total: number, series: number): string {
	const books = total - series;
	if (series === 0) return bookCount(books);
	if (books === 0) return seriesCount(series);
	return `${bookCount(books)} and ${seriesCount(series)}`;
}

export function bulkSummary(outcome: BulkOutcome): BulkSummary {
	const { succeeded, failures, kind } = outcome;
	const series = outcome.series ?? { succeeded: 0, failed: 0 };

	if (failures.length === 0) {
		return {
			headline: `${verb(kind)} ${itemCount(succeeded, series.succeeded)}`,
			hasFailures: false,
		};
	}

	if (succeeded === 0) {
		const one = series.failed === 1 ? "this series" : "this book";
		return {
			headline:
				failures.length === 1
					? `Couldn't ${failedVerb(kind)} ${one}`
					: `Couldn't ${failedVerb(kind)} ${itemCount(failures.length, series.failed)}`,
			detail: listFailures(failures),
			hasFailures: true,
		};
	}

	return {
		headline: `${verb(kind)} ${succeeded} of ${succeeded + failures.length}`,
		detail: listFailures(failures),
		hasFailures: true,
	};
}

export type DeleteSeriesItem = { title: string; chapterCount: number | undefined };

function seriesCount(count: number): string {
	return count === 1 ? "1 series" : `${count} series`;
}

/** "Delete book?", "Delete series?", "Delete 3 books and 1 series?" */
export function deleteTitle(bookTotal: number, seriesTotal: number): string {
	if (seriesTotal === 0)
		return bookTotal === 1 ? "Delete book?" : `Delete ${bookCount(bookTotal)}?`;
	if (bookTotal === 0) {
		return seriesTotal === 1 ? "Delete series?" : `Delete ${seriesCount(seriesTotal)}?`;
	}
	return `Delete ${bookCount(bookTotal)} and ${seriesCount(seriesTotal)}?`;
}

/** A series line names its chapters, since they go with it. */
export function seriesDeleteLine({ title, chapterCount }: DeleteSeriesItem): string {
	return chapterCount === undefined
		? `${title} (series and all its chapters)`
		: `${title} (series, ${chapterCountLabel(chapterCount)})`;
}

/** Series first: they take the most with them. */
export function deleteLines(
	bookTitles: readonly string[],
	series: readonly DeleteSeriesItem[],
): string[] {
	return [...series.map(seriesDeleteLine), ...bookTitles];
}
