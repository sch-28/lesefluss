import { toast } from "../../components/toast";

/** Where Show leads: the library root holds the card, the shelf filter lists a shelf's books. */
export function displayTarget(id: string, isCard: boolean) {
	return isCard
		? ({ to: "/tabs/library", search: {} } as const)
		: ({ to: "/tabs/library", search: { collection: id } } as const);
}

/** Where a collection's books went after its display changed, with Show to see it. No Undo: switching back is the same toggle. */
export function announceDisplay(id: string, isCard: boolean, show: () => void) {
	toast.success(
		isCard
			? "Shown as one card. Its books left the library list; search still finds them."
			: "Shown as a shelf. Its books are back in the library list.",
		{
			id: `collection-display-${id}`,
			action: { label: "Show", onClick: show },
		},
	);
}
