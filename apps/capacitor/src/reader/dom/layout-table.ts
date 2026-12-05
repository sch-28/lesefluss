const ownCells = (table: Element) =>
	[...table.children].flatMap((row) =>
		row.localName === "tr"
			? [...row.children].filter((cell) => /^t[dh]$/.test(cell.localName))
			: [],
	);

/**
 * A table that only places things side by side, as older EPUBs do with a title beside its
 * picture: no header cell, and a single cell or one holding an image or a table. It reads as
 * plain blocks, without a data table's grid (LESE-359).
 */
export function isLayoutTable(table: Element): boolean {
	const cells = ownCells(table);
	if (cells.some((cell) => cell.localName === "th")) return false;
	return cells.length <= 1 || cells.some((cell) => cell.querySelector("img, table") !== null);
}
