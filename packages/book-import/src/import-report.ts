/**
 * What the book-format importer could not carry over as it was, stored with
 * the book (`book_content.import_report`). Text is never part of it: every
 * entry is a count, and the only names are the element tags of unknown
 * elements, whose text stayed in the book.
 */
export type ImportReport = {
	/** Elements the converter has no mapping for, by tag. Their text is kept. */
	unknownElements: Record<string, number>;
	/** Links to anything other than an http(s) page or a place in the book, kept as plain text. */
	linksDropped: number;
	/** Images stored smaller than the file had them. */
	imagesScaled: number;
	/** Images left out: over a size limit, not a known image type, or not in the file. */
	imagesDropped: number;
	/** Parts of the file that could not be read, so their text is missing. */
	sectionsSkipped: number;
	/** Styling and structure the markup check had to remove; the text is unaffected. */
	structuresDropped: number;
};

export const IMPORT_REPORT_LIMITS = { tags: 40, tagChars: 40, count: 1_000_000_000 } as const;

const TAG_PATTERN = /^[a-z][a-z0-9._:-]*$/i;

export function emptyImportReport(): ImportReport {
	return {
		unknownElements: {},
		linksDropped: 0,
		imagesScaled: 0,
		imagesDropped: 0,
		sectionsSkipped: 0,
		structuresDropped: 0,
	};
}

export function countUnknownElements(
	report: ImportReport,
	tags: ReadonlyMap<string, number>,
): void {
	for (const [tag, n] of tags) {
		if (!TAG_PATTERN.test(tag) || tag.length > IMPORT_REPORT_LIMITS.tagChars) continue;
		const known = Object.keys(report.unknownElements).includes(tag)
			? report.unknownElements[tag]
			: undefined;
		if (
			known === undefined &&
			Object.keys(report.unknownElements).length >= IMPORT_REPORT_LIMITS.tags
		)
			continue;
		report.unknownElements[tag] = clampCount((known ?? 0) + n);
	}
}

/** Each category counted once per affected item, the sum of the elements for unknown ones. */
export function importReportCounts(report: ImportReport): {
	unknownElements: number;
	unknownTags: number;
	linksDropped: number;
	imagesScaled: number;
	imagesDropped: number;
	sectionsSkipped: number;
	structuresDropped: number;
} {
	const tags = Object.values(report.unknownElements);
	return {
		unknownElements: tags.reduce((a, b) => a + b, 0),
		unknownTags: tags.length,
		linksDropped: report.linksDropped,
		imagesScaled: report.imagesScaled,
		imagesDropped: report.imagesDropped,
		sectionsSkipped: report.sectionsSkipped,
		structuresDropped: report.structuresDropped,
	};
}

export function serializeImportReport(report: ImportReport): string {
	return JSON.stringify(report);
}

/** The stored report, or null for a missing or malformed one. Unknown fields are ignored. */
export function parseImportReport(json: string | null | undefined): ImportReport | null {
	if (!json) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch {
		return null;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const report = emptyImportReport();
	const tags = r.unknownElements;
	if (tags && typeof tags === "object" && !Array.isArray(tags)) {
		const entries = new Map<string, number>();
		for (const [tag, n] of Object.entries(tags)) {
			const count = asCount(n);
			if (count > 0) entries.set(tag, count);
		}
		countUnknownElements(report, entries);
	}
	report.linksDropped = asCount(r.linksDropped);
	report.imagesScaled = asCount(r.imagesScaled);
	report.imagesDropped = asCount(r.imagesDropped);
	report.sectionsSkipped = asCount(r.sectionsSkipped);
	report.structuresDropped = asCount(r.structuresDropped);
	return report;
}

function asCount(value: unknown): number {
	return typeof value === "number" && Number.isInteger(value) && value > 0 ? clampCount(value) : 0;
}

function clampCount(n: number): number {
	return Math.min(n, IMPORT_REPORT_LIMITS.count);
}
