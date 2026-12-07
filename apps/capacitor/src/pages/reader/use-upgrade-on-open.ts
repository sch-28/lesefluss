import { useEffect } from "react";
import { upgradeOnOpen, wantsUpgradeOnOpen } from "../../services/book-upgrade";
import type { StoredBookContent } from "../../services/book-upgrade/steps";
import type { Book } from "../../services/db/schema";

/** Lets the first paint and scroll of a fresh open settle before a re-parse starts. */
export const UPGRADE_DELAY_MS = 3000;

/**
 * A book an older importer made gets what the current one adds, once per
 * importer version, a while after it opens in either reader.
 */
export function useUpgradeOnOpen(
	book:
		| Pick<Book, "id" | "fileFormat" | "filePath" | "upgradeImporterVersion" | "positionUnit">
		| null
		| undefined,
	content: Pick<StoredBookContent, "markup" | "imageAnchors"> | null | undefined,
	hasWordIndex: boolean,
): void {
	const id = book?.id;
	const filePath = book?.filePath ?? null;
	const wanted = !!book && !!content && hasWordIndex && wantsUpgradeOnOpen(book, content);
	useEffect(() => {
		if (!wanted || !id) return;
		const controller = new AbortController();
		const timer = setTimeout(() => {
			void upgradeOnOpen({ id, filePath }, controller.signal);
		}, UPGRADE_DELAY_MS);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [id, filePath, wanted]);
}
