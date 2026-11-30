import { useMemo, useState } from "react";
import { storageReachOf, streamedBookFile } from "@/services/connectors/streamed-book";
import { connectorHooks } from "@/services/db/hooks/use-connectors";
import type { Book } from "@/services/db/schema";
import { type BookFile, keptFile } from "../pages/pages-file";

const MISSING: BookFile = { pages: null, away: { notConnected: null } };
const CHECKING: BookFile = { pages: null, away: null };

/**
 * Where a page book's pages come from: its kept file, else its place in the
 * user's storage when that connection is set up here.
 */
export function useBookFile(book: Book, filePath: string | null): BookFile {
	const connections = connectorHooks.useConnections().data;
	const reach = filePath ? "none" : storageReachOf(book, connections);
	const isConnected = reach === "here";
	const label = connections?.find((row) => row.id === book.sourceConnectorId)?.label ?? null;
	const [attempt, setAttempt] = useState(0);
	const { id, title, positionUnit, deleted, sourceConnectorId, sourcePath } = book;
	const { wordCount, originalFormat, fileFormat } = book;
	const kept = useMemo(() => (filePath ? keptFile(filePath) : null), [filePath]);
	const streamed = useMemo(() => {
		if (!isConnected) return null;
		const file = streamedBookFile({
			id,
			title,
			positionUnit,
			deleted,
			sourceConnectorId,
			sourcePath,
			wordCount,
			originalFormat,
			fileFormat,
		});
		return {
			...file,
			isStreamed: true,
			key: `${file.key}#${attempt}`,
			retry: () => setAttempt((n) => n + 1),
		};
	}, [
		isConnected,
		attempt,
		id,
		title,
		positionUnit,
		deleted,
		sourceConnectorId,
		sourcePath,
		wordCount,
		originalFormat,
		fileFormat,
	]);
	const pages = kept ?? streamed;
	return useMemo((): BookFile => {
		if (pages) return { pages, away: null };
		if (reach === "none") return MISSING;
		if (reach === "checking") return CHECKING;
		return { pages: null, away: { notConnected: { label } } };
	}, [pages, reach, label]);
}
