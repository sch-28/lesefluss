import { useNavigate } from "@tanstack/react-router";
import { createRequest } from "../../commands/signal";
import type { ImportSlot } from "../../services/db/queries/collections";

/**
 * Import new files into a collection, raised as its Add books page closes: the
 * library's import sheet answers it, and a collection's own page, which has no
 * import sheet, passes it on to the library showing that collection. The detour
 * replaces the collection's history entry, so back after the import isn't stale.
 */
export const collectionImportRequest = createRequest();

let pendingSlot: ImportSlot | null = null;

/** Import one file for an empty place of a collection; back leads to its page again. */
export function requestSlotImport(slot: ImportSlot): void {
	pendingSlot = slot;
	collectionImportRequest.raise();
}

/** The place the answered request was raised for, handed out once. */
export function takeImportSlot(): ImportSlot | null {
	const slot = pendingSlot;
	pendingSlot = null;
	return slot;
}

export function usePassImportToLibrary(collectionId: string): void {
	const navigate = useNavigate();
	collectionImportRequest.useForward(
		() =>
			void navigate({
				to: "/tabs/library",
				search: { collection: collectionId },
				replace: pendingSlot === null,
			}),
	);
}

/** An import slot in the storage page's address, beside the collection it is in. */
export function slotToParam(slot: ImportSlot): string {
	return slot.kind === "entry" ? `e-${slot.entryId}` : `n-${slot.index}`;
}

export function slotFromParam(
	param: string | undefined,
	collectionId: string | undefined,
): ImportSlot | undefined {
	if (!param || !collectionId) return undefined;
	if (/^e-[0-9a-f]{16}$/.test(param))
		return { collectionId, kind: "entry", entryId: param.slice(2), index: null };
	if (/^n-\d+(\.\d+)?$/.test(param))
		return { collectionId, kind: "number", index: Number(param.slice(2)) };
	return undefined;
}
