/**
 * Pictures in push order while their growth over the stored picture
 * (`storedBytes`, by id) fits `roomBytes` of the content quota, which already
 * counts the stored one. One that does not fit is left out of the push
 * (`without`), so the stored picture stays, and is named in `refused`.
 */
export function admitPictures<T>(
	items: readonly T[],
	{
		idOf,
		pictureOf,
		without,
	}: {
		idOf: (item: T) => string;
		/** Null for an item that brings no new picture. */
		pictureOf: (item: T) => string | null;
		without: (item: T) => T;
	},
	roomBytes: number,
	storedBytes: ReadonlyMap<string, number> = new Map(),
): { admitted: T[]; refused: string[]; grownBytes: number } {
	let room = roomBytes;
	let grownBytes = 0;
	const refused: string[] = [];
	const admitted = items.map((item) => {
		const picture = pictureOf(item);
		if (!picture) return item;
		const growth = picture.length - (storedBytes.get(idOf(item)) ?? 0);
		if (growth > room) {
			refused.push(idOf(item));
			return without(item);
		}
		room -= Math.max(0, growth);
		grownBytes += Math.max(0, growth);
		return item;
	});
	return { admitted, refused, grownBytes };
}
