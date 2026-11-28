import { toast } from "../../components/toast";

/** Where a collection's books went after its display changed, with Undo back to the old display. */
export function announceDisplay(id: string, isCard: boolean, undo: () => void) {
	toast.success(
		isCard
			? "Shown as one card. Its books left the library list; search still finds them."
			: "Shown as a shelf. Its books are back in the library list.",
		{ id: `collection-display-${id}`, action: { label: "Undo", onClick: undo } },
	);
}
