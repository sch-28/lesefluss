import { Preferences } from "@capacitor/preferences";
import type { EqualRun } from "@lesefluss/core";

/**
 * A revision this device made while signed out: the book kept its revision
 * number, but its text, and every anchor counted in it, moved on from the
 * text the account may hold at that number.
 */
export type LocalRevision = {
	fromRev: number;
	/** The text the device held at `fromRev` before it revised it. */
	fromHash: string;
	/** The text the device holds now. */
	toHash: string;
	/** From `fromHash`'s words to `toHash`'s. */
	runs: EqualRun[];
	/** The account refused it: the next pull takes the account's text in its place. */
	refused?: boolean;
};

const KEY = "sync_local_revisions";

let cache: Map<string, LocalRevision> | null = null;
// Confirmed against this sign-in's pull: the account holds `fromRev` with `fromHash`.
const ready = new Set<string>();
// Recorded, the text not changed yet: a pull must not settle against either text.
const underway = new Set<string>();

async function load(): Promise<Map<string, LocalRevision>> {
	if (cache) return cache;
	const { value } = await Preferences.get({ key: KEY });
	cache = new Map(value ? (Object.entries(JSON.parse(value)) as [string, LocalRevision][]) : []);
	return cache;
}

async function save(revisions: Map<string, LocalRevision>): Promise<void> {
	await Preferences.set({ key: KEY, value: JSON.stringify(Object.fromEntries(revisions)) });
}

/**
 * A second revision before sign-in folds into the first: the account only
 * knows `fromRev`. One that brings the first text back leaves nothing to tell.
 * Returns the undo, for a revision that is not taken in after all.
 */
export async function recordLocalRevision(
	bookId: string,
	revision: Omit<LocalRevision, "refused">,
): Promise<{ undo: () => Promise<void>; done: () => void }> {
	const revisions = await load();
	const earlier = revisions.get(bookId);
	const folded = earlier
		? { ...earlier, toHash: revision.toHash, runs: composeRuns(earlier.runs, revision.runs) }
		: revision;
	if (folded.fromHash === folded.toHash) revisions.delete(bookId);
	else revisions.set(bookId, { ...folded, refused: false });
	ready.delete(bookId);
	underway.add(bookId);
	await save(revisions).catch((err) => {
		underway.delete(bookId);
		throw err;
	});
	return {
		undo: async () => {
			ready.delete(bookId);
			if (earlier) revisions.set(bookId, earlier);
			else revisions.delete(bookId);
			await save(revisions);
		},
		done: () => {
			underway.delete(bookId);
		},
	};
}

export function isLocalRevisionUnderway(bookId: string): boolean {
	return underway.has(bookId);
}

export async function markLocalRevisionRefused(bookId: string): Promise<void> {
	const revisions = await load();
	const own = revisions.get(bookId);
	ready.delete(bookId);
	if (!own) return;
	revisions.set(bookId, { ...own, refused: true });
	await save(revisions);
}

export async function localRevisions(): Promise<ReadonlyMap<string, LocalRevision>> {
	return load();
}

export async function forgetLocalRevision(bookId: string): Promise<void> {
	const revisions = await load();
	ready.delete(bookId);
	if (revisions.delete(bookId)) await save(revisions);
}

export function markLocalRevisionReady(bookId: string): void {
	ready.add(bookId);
}

export function unmarkLocalRevisionReady(bookId: string): void {
	ready.delete(bookId);
}

/** Ready means confirmed against this sign-in's account. */
export function clearLocalRevisionsReady(): void {
	ready.clear();
}

export function isLocalRevisionReady(bookId: string): boolean {
	return ready.has(bookId);
}

export async function hasReadyLocalRevisions(): Promise<boolean> {
	for (const id of (await load()).keys()) if (ready.has(id)) return true;
	return false;
}

export function _resetLocalRevisionsForTests(): void {
	cache = null;
	ready.clear();
	underway.clear();
}

/** The runs of `first` then `second`: the words both kept. */
export function composeRuns(first: readonly EqualRun[], second: readonly EqualRun[]): EqualRun[] {
	const out: EqualRun[] = [];
	let j = 0;
	for (const a of first) {
		while (
			j < second.length &&
			(second[j] as EqualRun).from + (second[j] as EqualRun).length <= a.to
		) {
			j++;
		}
		for (let k = j; k < second.length; k++) {
			const b = second[k] as EqualRun;
			if (b.from >= a.to + a.length) break;
			const start = Math.max(a.to, b.from);
			const end = Math.min(a.to + a.length, b.from + b.length);
			if (end > start) {
				out.push({
					from: a.from + (start - a.to),
					to: b.to + (start - b.from),
					length: end - start,
				});
			}
		}
	}
	return out;
}
