import { openOriginal } from "../services/originals";

/**
 * Dev-only: the ms that `reads` range reads of `length` bytes at the head or the
 * tail of a book's stored original take together, each on a fresh source so no
 * cached block answers it. One read is under the timer's resolution, so only the sum is
 * worth comparing. The callsite is wrapped in `if (import.meta.env.DEV)`.
 */
export type E2ERangeReadMs = (
	bookId: string,
	reads: number,
	length: number,
	end: "head" | "tail",
) => Promise<number>;

export function exposeRangeReadTiming(
	filePathOf: (bookId: string) => Promise<string | null>,
): void {
	const time: E2ERangeReadMs = async (bookId, reads, length, end) => {
		const filePath = await filePathOf(bookId);
		if (!filePath) throw new Error(`No stored original for ${bookId}`);
		let total = 0;
		for (let i = 0; i < reads; i++) {
			const source = await openOriginal(filePath);
			const offset = end === "head" ? 0 : Math.max(0, source.size - length);
			const start = performance.now();
			await source.read(offset, Math.min(length, source.size));
			total += performance.now() - start;
		}
		return total;
	};
	(
		window as unknown as { __lesefluss_e2e_rangeReadMs?: E2ERangeReadMs }
	).__lesefluss_e2e_rangeReadMs = time;
}
