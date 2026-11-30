import { Button } from "@lesefluss/ui/button";
import { Info, Share2 } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { ShareCollectionSheet } from "../../components/social/share-collection-sheet";
import { toast } from "../../components/toast";
import { useSyncContext } from "../../contexts/sync-context";
import { queryHooks } from "../../services/db/hooks";
import type { Collection } from "../../services/db/schema";
import {
	collectionShareFailureMessage,
	useApplyCollectionShareUpdate,
	useCollectionShares,
} from "../../services/social/collection-shares";
import { formatDayMonth } from "../../utils/date-utils";
import type { HeaderAction } from "../_shared/detail-shell";
import type { CollectionSlot } from "./ordered-collection";

type CollectionSharing = {
	/** Share, on the reader's own ordered collection while signed in. */
	headerAction: HeaderAction | null;
	/** "Shared by ..." on a copy of a friend's list. */
	sharedBy: string | null;
	/** The sender's newer list, waiting to be applied to this copy. */
	updateBanner: React.ReactNode;
	sheet: React.ReactNode;
};

/**
 * The sharing side of a collection's page: the share sheet of the reader's own
 * ordered collection, and on a copy of a friend's list who sent it, the update
 * they sent since and its removal after a takedown.
 */
export function useCollectionSharing(
	collection: Pick<Collection, "id" | "name" | "ordered"> | undefined,
	slots: readonly CollectionSlot[],
): CollectionSharing {
	const { isLoggedIn } = useSyncContext();
	const shares = useCollectionShares(isLoggedIn && !!collection);
	const apply = useApplyCollectionShareUpdate();
	const remove = queryHooks.useDeleteCollection();
	const [isSheetOpen, setSheetOpen] = useState(false);

	const received = collection
		? shares.data?.received.find((r) => r.copyCollectionId === collection.id)
		: undefined;
	const removedCopyId = received?.state === "removed" ? received.copyCollectionId : null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: the mutation object changes every render
	useEffect(() => {
		if (removedCopyId) remove.mutate(removedCopyId);
	}, [removedCopyId]);

	if (!collection) return { headerAction: null, sharedBy: null, updateBanner: null, sheet: null };

	const applyUpdate = () => {
		if (!received) return;
		apply.mutate(
			{ shareId: received.shareId, copyCollectionId: received.copyCollectionId },
			{
				onSuccess: () => toast.success("List updated."),
				onError: (err) => toast.error(collectionShareFailureMessage(err)),
			},
		);
	};

	const sender = received?.sender?.name;
	return {
		headerAction:
			isLoggedIn && collection.ordered && !received
				? { label: "Share collection", icon: Share2, onClick: () => setSheetOpen(true) }
				: null,
		sharedBy: received
			? `Shared by ${sender ?? "a friend"} · ${formatDayMonth(received.updatedAt)}`
			: null,
		updateBanner: received?.updateAvailable ? (
			<div
				className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-muted p-3 text-muted-foreground text-sm"
				data-testid="collection-share-update"
			>
				<Info className="size-4 shrink-0" />
				<span className="min-w-0 flex-1">
					{sender ?? "Your friend"} sent an update of this list. Applying it replaces the entries
					here; your own books link up again.
				</span>
				<Button size="sm" variant="outline" disabled={apply.isPending} onClick={applyUpdate}>
					{apply.isPending ? "Applying…" : "Apply update"}
				</Button>
			</div>
		) : null,
		sheet: (
			<ShareCollectionSheet
				isOpen={isSheetOpen}
				onClose={() => setSheetOpen(false)}
				collectionId={collection.id}
				collectionName={collection.name}
				slots={slots}
			/>
		),
	};
}
