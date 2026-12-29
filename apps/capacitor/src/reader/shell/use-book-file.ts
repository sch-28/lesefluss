import { useMemo, useState } from "react";
import { hasStoragePlace, streamedBookFile } from "@/services/connectors/streamed-book";
import type { Book } from "@/services/db/schema";
import { type BookFile, keptFile } from "../pages/pages-file";
import { showsKeptFile, takesReplacedFile } from "./replaced-pages";
import { useStoragePlace } from "./use-storage-place";

/**
 * Where a page book's pages come from, in this order: its kept file, its
 * place in storage when that connection is set up here, else the synced file
 * (for a copy, its owner's), which `away` offers.
 */
export function useBookFile(book: Book, filePath: string | null): BookFile {
	const { place, away, recheck } = useStoragePlace(book, filePath);
	const [attempt, setAttempt] = useState(0);
	const { id, title, positionUnit, deleted, sourceConnectorId, sourcePath } = book;
	const { wordCount, originalFormat, fileFormat } = book;
	const connectorId = place?.connectorId;
	const path = place?.path;
	const isInStorage = hasStoragePlace(book);
	const kept = useMemo(() => {
		if (!filePath) return null;
		const file = keptFile(filePath);
		return isInStorage ? showsKeptFile(file) : file;
	}, [filePath, isInStorage]);
	const streamed = useMemo(() => {
		if (connectorId === undefined || path === undefined) return null;
		const sourced = { id, title, positionUnit, deleted, sourceConnectorId, sourcePath };
		const read = { wordCount, originalFormat, fileFormat };
		const file = streamedBookFile({ ...sourced, ...read }, { connectorId, path });
		return {
			...file,
			...takesReplacedFile({ id, wordCount }, { connectorId, path }, file),
			isStreamed: true,
			key: `${file.key}#${attempt}`,
			retry: () => {
				recheck();
				setAttempt((n) => n + 1);
			},
		};
	}, [
		connectorId,
		path,
		attempt,
		recheck,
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
	return useMemo(
		(): BookFile => (pages ? { pages, away: null } : { pages: null, away }),
		[pages, away],
	);
}
