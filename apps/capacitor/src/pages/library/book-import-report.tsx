import { type ImportReport, parseImportReport } from "@lesefluss/book-import/import-report";
import { cn } from "@lesefluss/ui/utils";
import { ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { CARD_SURFACE } from "@/components/card";
import { SECTION_TITLE } from "@/components/section-header";
import { formatCount } from "@/utils/format-number";

const SHOWN_TAGS = 3;

export const PAGE_BOOK_NOTE = "Imported as pages: no text to read aloud or search";

const plural = (n: number, one: string, many: string) =>
	`${formatCount(n)} ${n === 1 ? one : many}`;

/** One line per thing the importer could not carry over as it was. */
export function importReportNotes(report: ImportReport, isPageBook = false): React.ReactNode[] {
	const notes: React.ReactNode[] = isPageBook ? [PAGE_BOOK_NOTE] : [];
	const tags = Object.entries(report.unknownElements).sort((a, b) => b[1] - a[1]);
	const unknown = tags.reduce((sum, [, n]) => sum + n, 0);
	if (unknown > 0) {
		notes.push(
			<>
				{plural(unknown, "unknown element", "unknown elements")} kept as plain text (
				{tags.slice(0, SHOWN_TAGS).map(([tag], i) => (
					<span key={tag}>
						{i > 0 && ", "}
						<code>&lt;{tag}&gt;</code>
					</span>
				))}
				{tags.length > SHOWN_TAGS && `, ${tags.length - SHOWN_TAGS} more`})
			</>,
		);
	}
	if (report.imagesScaled > 0)
		notes.push(
			`${plural(report.imagesScaled, "image", "images")} larger than the limit, scaled down`,
		);
	if (report.imagesDropped > 0)
		notes.push(
			`${plural(report.imagesDropped, "image", "images")} left out: too large, not an image, or not in the file`,
		);
	if (report.linksDropped > 0)
		notes.push(
			`${plural(report.linksDropped, "link", "links")} to something other than a web page kept as plain text`,
		);
	if (report.structuresDropped > 0)
		notes.push(
			`${plural(report.structuresDropped, "piece", "pieces")} of styling or structure shown without it`,
		);
	if (report.sectionsSkipped > 0)
		notes.push(
			`${plural(report.sectionsSkipped, "part", "parts")} of the file couldn't be read, and ${
				report.sectionsSkipped === 1 ? "its" : "their"
			} text is missing`,
		);
	return notes;
}

/**
 * What the book-format importer could not carry over, as one row that opens
 * in place. Only a book that importer made has a report; any other renders
 * nothing. Its data comes with the book content the page already waits on, so
 * the row never appears after the page.
 */
export function BookImportReport({
	json,
	isPageBook = false,
}: {
	json: string | null | undefined;
	isPageBook?: boolean;
}) {
	const [isOpen, setIsOpen] = useState(false);
	const panelId = useId();
	const panelRef = useRef<HTMLDivElement>(null);
	// The row sits near the end of the page; without the scroll the opened list can stay below the fold.
	useEffect(() => {
		if (isOpen) panelRef.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
	}, [isOpen]);
	const report = parseImportReport(json);
	if (!report) return null;
	const notes = importReportNotes(report, isPageBook);

	return (
		<section className={cn(CARD_SURFACE, "mt-4")}>
			<h2 className={SECTION_TITLE}>
				<button
					type="button"
					aria-expanded={isOpen}
					aria-controls={panelId}
					onClick={() => setIsOpen((v) => !v)}
					className="flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left"
				>
					<span className="flex-1">Import report</span>
					{notes.length > 0 && (
						<span className="rounded-full bg-warning/10 px-2 py-0.5 text-warning text-xs">
							{plural(notes.length, "note", "notes")}
						</span>
					)}
					<ChevronDown
						aria-hidden
						className={cn(
							"size-4 shrink-0 text-muted-foreground transition-transform",
							isOpen && "rotate-180",
						)}
					/>
				</button>
			</h2>
			<div ref={panelRef} id={panelId} hidden={!isOpen} className="px-4 pb-4 text-sm">
				{notes.length > 0 ? (
					<ul className="list-disc space-y-1 pl-5 text-muted-foreground">
						{notes.map((note, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a fixed list, rebuilt whole
							<li key={i}>{note}</li>
						))}
					</ul>
				) : (
					<p className="text-muted-foreground">Everything in the file was carried over.</p>
				)}
				{notes.length > 0 && !isPageBook && report.sectionsSkipped === 0 && (
					<p className="mt-2 text-success text-xs">No text was lost.</p>
				)}
			</div>
		</section>
	);
}
