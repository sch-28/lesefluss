import type { DbExecutor } from "~/db";
import { type BookOrigin, originKey } from "~/lib/origin";
import { revisionMapsOf, type Shift, shiftBetween } from "~/lib/revision-remap";

/** A buddy read stores its comment anchors in the revision it was pinned to at creation. */
export type PinnedRead = BookOrigin & { contentRev: number };

/**
 * The revision a viewer's words count in: the one their client holds (see
 * `requestClientRev`), which can lag their row but never lead it; their row's
 * when the client states none.
 */
export function viewerRevision(rowRev: number, clientRev: number | undefined): number {
	return clientRev === undefined ? rowRev : Math.min(clientRev, rowRev);
}

export type RevisionShifts = (fromRev: number, toRev: number) => Shift;

/**
 * Translation between the pinned revision and the members' `revs`. The maps
 * are read only when one of them differs from the pinned revision.
 */
export async function revisionShiftsFor(
	exec: DbExecutor,
	read: PinnedRead,
	revs: Iterable<number>,
): Promise<RevisionShifts> {
	const all = [...revs];
	const inPlay = [read.contentRev, ...all];
	const maps = all.some((rev) => rev !== read.contentRev)
		? (
				await revisionMapsOf(exec, [
					{ ...read, minRev: Math.min(...inPlay), maxRev: Math.max(...inPlay) },
				])
			).get(originKey(read))
		: undefined;
	const built = new Map<string, Shift>();
	return (fromRev, toRev) => {
		const key = `${fromRev}>${toRev}`;
		let shift = built.get(key);
		if (!shift) {
			shift = shiftBetween(maps, fromRev, toRev);
			built.set(key, shift);
		}
		return shift;
	};
}
