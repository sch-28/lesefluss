import { markBytes, type PageMark } from "./mark-model";

const NONE: readonly PageMark[] = Object.freeze([]);
const byAge = (a: PageMark, b: PageMark) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

/** A book's marks as shown, by page and by id, with their weight. */
export function marksOnPages() {
	const pages = new Map<number, readonly PageMark[]>();
	const byId = new Map<string, PageMark>();
	let bytes = 0;
	const take = (id: string) => {
		const kept = byId.get(id);
		if (!kept) return;
		byId.delete(id);
		bytes -= markBytes(kept);
		const on = pages.get(kept.page) ?? NONE;
		pages.set(
			kept.page,
			on.filter((other) => other.id !== id),
		);
	};
	return {
		get: (id: string) => byId.get(id),
		all: () => [...byId.values()],
		on: (page: number): readonly PageMark[] => pages.get(page) ?? NONE,
		drawn: (pageCount: number) =>
			[...pages.keys()]
				.filter((page) => page < pageCount && pages.get(page)?.length)
				.sort((a, b) => a - b),
		count: () => byId.size,
		bytes: () => bytes,
		take,
		/** A mark already there under the same id gives way to this version. */
		put(mark: PageMark) {
			take(mark.id);
			byId.set(mark.id, mark);
			bytes += markBytes(mark);
			pages.set(mark.page, [...(pages.get(mark.page) ?? NONE), mark].sort(byAge));
		},
	};
}
