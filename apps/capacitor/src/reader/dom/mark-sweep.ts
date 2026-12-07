/** Bounds the inline work, so marks piled on the same text cannot blow up the DOM. */
const MAX_OVERLAPPING_MARKS = 64;

/**
 * Ranges sorted by start, queried with a `from` that never decreases, which
 * holds because leaves render in text order. A range starting where
 * MAX_OVERLAPPING_MARKS ranges already overlap is dropped; any number may
 * follow one another.
 */
export class Sweep<T extends { start: number; end: number }> {
	private next = 0;
	private open: T[] = [];
	/** The open ranges' ends, ascending. */
	private ends: number[] = [];

	constructor(private readonly items: readonly T[]) {}

	overlapping(from: number, to: number): T[] {
		this.open = this.open.filter((r) => r.end > from);
		this.ends.splice(0, firstAbove(this.ends, from));
		while (this.next < this.items.length && this.items[this.next].start < to) {
			const item = this.items[this.next++];
			if (item.end <= from) continue;
			if (this.ends.length - firstAbove(this.ends, item.start) >= MAX_OVERLAPPING_MARKS) continue;
			this.open.push(item);
			this.ends.splice(firstAbove(this.ends, item.end), 0, item.end);
		}
		return this.open.filter((r) => r.start < to);
	}
}

/** Index of the first value above `value` in an ascending list. */
function firstAbove(values: readonly number[], value: number): number {
	let lo = 0;
	let hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		if (values[mid] <= value) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}
