import { useQuery } from "@tanstack/react-query";
import type React from "react";
import { Card } from "@/components/card";
import { useCopyPlaceNames } from "@/components/connectors/copy-access";
import { hasCopyPlace } from "@/services/connectors/streamed-book";
import { formatBytes } from "@/utils/format-bytes";
import { formatCount } from "@/utils/format-number";
import type { Connection } from "../../services/connectors/connections";
import { bookKeys } from "../../services/db/hooks/query-keys";
import { connectorHooks } from "../../services/db/hooks/use-connectors";
import type { Book } from "../../services/db/schema";
import { originalFileSize } from "../../services/originals";
import { isPageBook, pageCountOf, shownFormatOf } from "../../services/page-books";
import { formatDate } from "../../utils/date-utils";
import { useBookJourney } from "./book-journey";

/**
 * Facts about the file itself.
 *
 * The hero's description needs a catalog blurb or one the reader wrote; most
 * sideloaded books have neither, which is most of a real library. This fills
 * that gap with what the import already recorded.
 */
export function BookFileCard({ book, children }: { book: Book; children?: React.ReactNode }) {
	// The journey above shows the dates once the book has one, the chapter list below the chapter count.
	const { journey } = useBookJourney(book);
	const { data: connections } = connectorHooks.useConnections();
	const isPlacedCopy = hasCopyPlace(book);
	const copyPlace = useCopyPlaceNames(book, isPlacedCopy);
	const rows: Array<[string, string]> = [
		["Format", formatOf(book)],
		[
			"Length",
			isPageBook(book)
				? `${formatCount(pageCountOf(book))} pages`
				: `${formatCount(book.wordCount)} words`,
		],
	];
	const size = useFileSize(book);
	if (size !== null) rows.push(["Size", size]);
	if (!journey) {
		rows.push(["Added", formatDate(book.addedAt)]);
		if (book.finishedAt != null) rows.push(["Finished", formatDate(book.finishedAt)]);
	}
	rows.push([
		"Source",
		isPlacedCopy
			? `${copyPlace.label}, shared by ${copyPlace.owner}`
			: describeSource(book, connections),
	]);

	return (
		<Card title="About this file" className="mt-4">
			{/* One label-value row per line on a phone; two side-by-side pairs were too narrow for "123,456 words". */}
			<dl className="grid grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
				{rows.map(([label, value]) => (
					<div key={label} className="flex flex-wrap items-baseline justify-between gap-x-2">
						<dt className="text-muted-foreground text-xs">{label}</dt>
						<dd className="ml-auto min-w-0 break-words text-right font-medium">{value}</dd>
					</div>
				))}
			</dl>
			{children}
		</Card>
	);
}

const TEXT_FORMATS = new Set(["txt", "md"]);

/**
 * A text book's size is its text's; any other book's is its kept file's, shown only where this
 * device holds the file, as its text is not what the reader imported. A blank keeps the row while it loads.
 */
function useFileSize(book: Book): string | null {
	const { filePath } = book;
	const { data: fileSize, isPending } = useQuery({
		queryKey: bookKeys.fileSize(book.id, filePath ?? ""),
		queryFn: () => (filePath ? originalFileSize(filePath) : null),
		enabled: !!filePath && !TEXT_FORMATS.has(book.fileFormat),
		staleTime: Number.POSITIVE_INFINITY,
	});
	if (TEXT_FORMATS.has(book.fileFormat)) return book.size > 0 ? formatBytes(book.size) : null;
	if (filePath && isPending) return "\u00a0";
	return fileSize ? formatBytes(fileSize) : null;
}

/**
 * A CBR is stored as the CBZ it was converted to; only the device that
 * converted it holds both fingerprints, so only there does it say so.
 */
function formatOf(book: Book): string {
	const format = shownFormatOf(book);
	const converted =
		book.originalFormat === "cbz" &&
		book.originalSha256 != null &&
		book.sourceSha256 != null &&
		book.originalSha256 !== book.sourceSha256;
	return converted ? `${format} (from CBR)` : format;
}

function describeSource(
	book: Book,
	connections: readonly Pick<Connection, "id" | "label" | "connectedHere">[] | undefined,
): string {
	if (book.sourceConnectorId) {
		const connection = connections?.find((c) => c.id === book.sourceConnectorId);
		if (connection?.connectedHere) return connection.label;
		return `${connection?.label ?? "Your storage"}, not set up on this device`;
	}
	switch (book.source) {
		case "gutenberg":
			return "Project Gutenberg";
		case "standard_ebooks":
			return "Standard Ebooks";
		case "url":
			return "Web page";
		case "serial":
			return "Serial";
		default:
			return "Imported file";
	}
}
