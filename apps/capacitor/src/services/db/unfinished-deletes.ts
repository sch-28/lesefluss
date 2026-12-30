import { log } from "../../utils/log";
import { deleteBookmark } from "./queries/bookmarks";
import { deleteHighlight } from "./queries/highlights";

const KEY = "lesefluss:unfinished-deletes";

export type DeletedRow = { kind: "highlight" | "bookmark"; id: string };

function read(): DeletedRow[] {
	try {
		const rows = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
		return Array.isArray(rows) ? rows.filter((row): row is DeletedRow => !!row?.id) : [];
	} catch {
		return [];
	}
}

function write(rows: DeletedRow[]): void {
	try {
		if (rows.length > 0) localStorage.setItem(KEY, JSON.stringify(rows));
		else localStorage.removeItem(KEY);
	} catch {
		// Without storage a delete can only be lost with the page that closes on it.
	}
}

const without = (rows: DeletedRow[], gone: readonly DeletedRow[]) =>
	rows.filter((row) => !gone.some(({ kind, id }) => row.kind === kind && row.id === id));

/**
 * Notes deletes synchronously before they are written: writes run one after the
 * other, and a closing page may get no further than the first.
 */
export function noteDeletes(rows: readonly DeletedRow[]): void {
	write([...without(read(), rows), ...rows]);
}

export function forgetDeletes(rows: readonly DeletedRow[]): void {
	write(without(read(), rows));
}

/** Finishes, at start, the deletes a closed page did not get to. */
export async function finishDeletes(): Promise<void> {
	for (const row of read()) {
		// Forgotten first: a row whose delete fails shows again, and no later start may take it away.
		forgetDeletes([row]);
		await (row.kind === "highlight" ? deleteHighlight(row.id) : deleteBookmark(row.id)).catch(
			(err: unknown) => log.warn("db", "could not finish a delete:", err),
		);
	}
}
