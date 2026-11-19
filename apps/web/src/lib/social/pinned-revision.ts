import type { DbExecutor } from "~/db";
import { type BookOrigin, originKey } from "~/lib/origin";
import { revisionMapsOf, type Shift, shiftBetween } from "~/lib/revision-remap";

/** A buddy read stores its comment anchors in the revision it was pinned to at creation. */
export type PinnedRead = BookOrigin & { contentRev: number };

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
