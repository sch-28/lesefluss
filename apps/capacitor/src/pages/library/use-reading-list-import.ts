import { useNavigate } from "@tanstack/react-router";
import { toast } from "../../components/toast";
import { queryHooks } from "../../services/db/hooks";
import type { ReadingListImport } from "../../services/reading-list-import";
import { formatCount } from "../../utils/format-number";
import { log } from "../../utils/log";
import { announceDisplay } from "./collection-display-toast";
import { ERROR_TOASTS } from "./import-errors";

function readingListSummary({ name, total, inLibrary }: ReadingListImport): string {
	const issues = total === 1 ? "issue" : "issues";
	return `${name}: ${formatCount(inLibrary)} of ${formatCount(total)} ${issues} in your library`;
}

/**
 * Import a .cbl and open the new collection. Its toast offers the card display,
 * the one moment a reading list is likely to want it; shelf stays the default.
 */
export function useReadingListImport(): { importReadingList: () => void } {
	const importList = queryHooks.useImportReadingList();
	const setDisplay = queryHooks.useSetCollectionDisplay();
	const navigate = useNavigate();

	const importReadingList = async () => {
		let result: ReadingListImport;
		try {
			result = await importList.mutateAsync();
		} catch (err) {
			const code = err instanceof Error ? err.message : "";
			if (code === "CANCELLED") return;
			const known = ERROR_TOASTS[code];
			if (known) toast.warning(known.msg);
			else {
				log.warn("collections", "reading list import failed:", err);
				toast.error("Couldn't import the reading list");
			}
			return;
		} finally {
			importList.reset();
		}
		const { collectionId: id } = result;
		navigate({ to: "/tabs/library/collections/$id", params: { id } });
		toast.success(readingListSummary(result), {
			id: `reading-list-${id}`,
			action: {
				label: "Show as one card",
				onClick: () => {
					setDisplay.mutate({ id, display: "card" });
					announceDisplay(id, true, () => setDisplay.mutate({ id, display: null }));
				},
			},
		});
	};

	return { importReadingList: () => void importReadingList() };
}
