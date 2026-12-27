import { useSyncExternalStore } from "react";
import { toast } from "../../../components/toast";
import { log } from "../../../utils/log";
import { errorMessage } from "../../telemetry";
import { type DeletedRow, forgetDeletes, noteDeletes } from "../unfinished-deletes";

export const REMOVAL_UNDO_MS = 6000;

type Removal = {
	kind: DeletedRow["kind"];
	ids: readonly string[];
	/** What the toast says, such as "Bookmark deleted". */
	message: string;
	/** Deletes the rows and refetches the lists that show them. */
	commit: () => Promise<void>;
	/** Puts the rows back after `commit` ran early, under new ids: a synced delete is final. */
	restore: () => Promise<void>;
};
type OpenRemoval = { commitNow: () => Promise<void> };

const open = new Set<OpenRemoval>();
const listeners = new Set<() => void>();
let hidden: ReadonlySet<string> = new Set();

function setHidden(ids: readonly string[], isHidden: boolean) {
	const next = new Set(hidden);
	for (const id of ids) {
		if (isHidden) next.add(id);
		else next.delete(id);
	}
	hidden = next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Ids of rows that wait for their delete: no list shows them. */
export function useHiddenRemovals(): ReadonlySet<string> {
	return useSyncExternalStore(subscribe, () => hidden);
}

export function withoutHidden<T extends { id: string }>(
	rows: T[],
	hiddenIds: ReadonlySet<string>,
): T[] {
	return rows.some((row) => hiddenIds.has(row.id))
		? rows.filter((row) => !hiddenIds.has(row.id))
		: rows;
}

/**
 * Hides the rows at once and deletes them when the Undo toast ends. Until then
 * nothing is written, so an undone delete leaves nothing for a sync to carry.
 */
export function removeWithUndo({ kind, ids, message, commit, restore }: Removal): void {
	const rows = ids.map((id) => ({ kind, id }));
	let committed: Promise<void> | null = null;
	const removal: OpenRemoval = {
		commitNow: () => {
			clearTimeout(timer);
			open.delete(removal);
			if (committed) return committed;
			noteDeletes(rows);
			committed = commit()
				.catch((err: unknown) => {
					log.warn("undo", "a delayed delete failed:", errorMessage(err));
					toast.error("Couldn't delete it");
				})
				.finally(() => {
					forgetDeletes(rows);
					setHidden(ids, false);
				});
			return committed;
		},
	};
	const timer = setTimeout(() => void removal.commitNow(), REMOVAL_UNDO_MS);
	const undo = async () => {
		if (committed) {
			await committed;
			await restore();
			return;
		}
		clearTimeout(timer);
		open.delete(removal);
		setHidden(ids, false);
	};
	open.add(removal);
	setHidden(ids, true);
	toast.success(message, {
		duration: REMOVAL_UNDO_MS,
		countdown: true,
		action: {
			label: "Undo",
			onClick: () =>
				void undo().catch((err: unknown) => {
					log.warn("undo", "bringing a row back failed:", errorMessage(err));
					toast.error("Couldn't bring it back");
				}),
		},
	});
}

/** Runs every waiting delete now. */
export async function commitRemovals(): Promise<void> {
	await Promise.all([...open].map((removal) => removal.commitNow()));
}

// An app closed or killed inside the undo window must not bring the row back.
if (typeof document !== "undefined") {
	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "hidden") void commitRemovals();
	});
}
