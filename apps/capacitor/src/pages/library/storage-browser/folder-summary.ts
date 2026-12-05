import type { FolderStats } from "@/services/connectors/storage-source";
import { formatBytes } from "@/utils/format-bytes";
import { formatCount } from "@/utils/format-number";

const plural = (n: number, one: string, many: string) =>
	`${formatCount(n)} ${n === 1 ? one : many}`;

export const itemCount = (n: number) => plural(n, "item", "items");

/** "12 books · 1.2 GB"; a folder whose listing hit its cap says "More than". */
export function folderSummary(stats: FolderStats): string {
	const size = formatBytes(stats.bytes);
	if (stats.more) return `More than ${plural(stats.books, "book", "books")} · over ${size}`;
	return `${stats.books === 0 ? "No books" : plural(stats.books, "book", "books")} · ${size}`;
}
