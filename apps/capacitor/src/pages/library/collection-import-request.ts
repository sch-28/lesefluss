import { useNavigate } from "@tanstack/react-router";
import { createRequest } from "../../commands/signal";

/**
 * Import new files into a collection, raised as its Add books page closes: the
 * library's import sheet answers it, and a collection's own page, which has no
 * import sheet, passes it on to the library showing that collection. The detour
 * replaces the collection's history entry, so back after the import isn't stale.
 */
export const collectionImportRequest = createRequest();

export function usePassImportToLibrary(collectionId: string): void {
	const navigate = useNavigate();
	collectionImportRequest.useForward(
		() =>
			void navigate({ to: "/tabs/library", search: { collection: collectionId }, replace: true }),
	);
}
