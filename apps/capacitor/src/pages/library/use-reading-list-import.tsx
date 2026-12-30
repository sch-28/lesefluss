import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useMemo, useState } from "react";
import { toast } from "../../components/toast";
import { queryHooks } from "../../services/db/hooks";
import type { ReadingListImport } from "../../services/reading-list-import";
import { formatCount } from "../../utils/format-number";
import { log } from "../../utils/log";
import { announceDisplay, displayTarget } from "./collection-display-toast";
import { ERROR_TOASTS } from "./import-errors";
import { type ReadingListDraft, ReadingListImportDialog } from "./reading-list-import-dialog";

function readingListSummary({ name, total, inLibrary }: ReadingListImport): string {
	if (total === 0) return `${name}: created`;
	const issues = total === 1 ? "issue" : "issues";
	return `${name}: ${formatCount(inLibrary)} of ${formatCount(total)} ${issues} in your library`;
}

/**
 * Open the reading-list dialog, with the collection name already typed if any;
 * its Create makes the collection and opens it.
 * The toast offers the card display, the one moment a reading list is likely
 * to want it; shelf stays the default. `replace` opens it in place of the
 * current page, after `onImported`. The caller renders `dialog`.
 */
export function useReadingListImport(
	options: { replace?: boolean; onImported?: () => void } = {},
): { importReadingList: (name?: string) => void; dialog: ReactNode } {
	const importList = queryHooks.useImportReadingList();
	const { data: collections } = queryHooks.useCollections();
	const takenNames = useMemo(() => (collections ?? []).map((c) => c.name), [collections]);
	const [initialName, setInitialName] = useState("");
	const setDisplay = queryHooks.useSetCollectionDisplay();
	const navigate = useNavigate();
	const [isOpen, setIsOpen] = useState(false);

	const create = async (list: ReadingListDraft) => {
		let result: ReadingListImport;
		try {
			result = await importList.mutateAsync(list);
		} catch (err) {
			const code = err instanceof Error ? err.message : "";
			const known = ERROR_TOASTS[code];
			if (known) toast.warning(known.msg);
			else {
				log.warn("collections", "reading list import failed:", err);
				toast.error("Couldn't import the reading order");
			}
			return;
		} finally {
			importList.reset();
		}
		const { collectionId: id } = result;
		setIsOpen(false);
		options.onImported?.();
		navigate({ to: "/tabs/library/collections/$id", params: { id }, replace: options.replace });
		toast.success(readingListSummary(result), {
			id: `reading-list-${id}`,
			action: {
				label: "Show as one card",
				onClick: () => {
					setDisplay.mutate({ id, display: "card" });
					announceDisplay(id, true, () => navigate(displayTarget(id, true)));
				},
			},
		});
	};

	const dialog = (
		<ReadingListImportDialog
			open={isOpen}
			isCreating={importList.isPending}
			initialName={initialName}
			takenNames={takenNames}
			onClose={() => setIsOpen(false)}
			onCreate={(list) => void create(list)}
		/>
	);
	const importReadingList = (name = "") => {
		setInitialName(name);
		setIsOpen(true);
	};
	return { importReadingList, dialog };
}
