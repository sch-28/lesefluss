import {
	FIRST_CONTENT_REV,
	type RevisionTranslator,
	type SyncResponse,
	type SyncResponseBook,
	translateWordPosition,
	wordPos,
} from "@lesefluss/core";
import { log } from "../../utils/log";
import { queries } from "../db/queries";
import type { Book } from "../db/schema";
import { alignOffThread } from "../sync/align-off-thread";
import { isLocalRevisionUnderway } from "../sync/local-revisions";
import { shiftedBookAnchors, wordIn } from "../sync/revise";
import { withoutBooks } from "../sync/revision-intake";

export type HeldRevisionPlacement = {
	data: SyncResponse;
	/** Books an anchor of which had its words missing in the text held here and landed beside them. */
	approximate: Set<string>;
	/** Books whose texts do not align: nothing of them is in `data`. */
	unplaced: Set<string>;
};

/**
 * A backup is no source of text revisions: each book this library holds at
 * another text keeps it, and the backup's position and anchors are counted onto
 * it through the alignment of the two texts. A book whose texts do not align
 * leaves the snapshot: at an equal revision number the merge would take its
 * anchors word for word.
 */
export async function ontoHeldRevisions(
	data: SyncResponse,
	localBooks: readonly Book[],
	backupText: (bookId: string) => Promise<string | null>,
): Promise<HeldRevisionPlacement> {
	const local = new Map(localBooks.map((b) => [b.id, b]));
	const approximate = new Set<string>();
	const unplaced = new Set<string>();
	let out = data;
	for (const entry of data.books) {
		const here = local.get(entry.bookId);
		if (!here || here.deleted || entry.deleted || entry.seriesId) continue;
		if (sameText(entry, here) || isLocalRevisionUnderway(here.id)) continue;
		const placed = await placeInHeldText(entry.bookId, here, entry.tokenizerVersion, backupText);
		if (!placed) {
			unplaced.add(entry.bookId);
			continue;
		}
		const { shift, wordCount } = placed;
		const anchors = shiftedBookAnchors(out, entry.bookId, shift, wordCount, { flagSnapped: true });
		const position = shift(entry.wordPosition);
		if (
			!position.exact ||
			anchors.highlights.some((h) => h.bookId === entry.bookId && h.anchorSnapped) ||
			out.bookmarks?.some((b) => b.bookId === entry.bookId && !shift(b.word).exact)
		) {
			approximate.add(entry.bookId);
		}
		const at = wordIn(shift, wordCount);
		out = {
			...out,
			...anchors,
			books: out.books.map((b) =>
				b === entry
					? {
							...b,
							contentRev: here.contentRev,
							contentHash: here.contentHash ?? undefined,
							tokenizerVersion: here.tokenizerVersion,
							wordCount,
							wordPosition: wordPos(at(b.wordPosition)),
							// As the pull's held view: a position only near its word yields to an exact one of the same read.
							updatedAt: position.exact ? b.updatedAt : b.updatedAt - 1,
						}
					: b,
			),
		};
	}
	return { data: withoutBooks(out, unplaced), approximate, unplaced };
}

/** Two revisions of one number can be different texts: staging and production each revise on their own. */
function sameText(entry: SyncResponseBook, here: Book): boolean {
	if ((entry.contentRev ?? FIRST_CONTENT_REV) !== here.contentRev) return false;
	return (
		entry.contentHash == null || here.contentHash == null || entry.contentHash === here.contentHash
	);
}

type Placement = { shift: RevisionTranslator; wordCount: number };

const unchanged: RevisionTranslator = (position) => ({ position, exact: true });

async function placeInHeldText(
	bookId: string,
	here: Book,
	backupTokenizer: number | null | undefined,
	backupText: (bookId: string) => Promise<string | null>,
): Promise<Placement | null> {
	const [theirs, ours] = await Promise.all([backupText(bookId), queries.getBookContent(bookId)]);
	if (theirs == null || !ours) return null;
	const tokenizerVersion = backupTokenizer ?? 1;
	if (theirs === ours.content && tokenizerVersion === here.tokenizerVersion && here.wordCount > 0) {
		return { shift: unchanged, wordCount: here.wordCount };
	}
	const aligned = await alignOffThread(
		{ text: theirs, tokenizerVersion },
		{ text: ours.content, tokenizerVersion: here.tokenizerVersion },
	).catch((err: unknown) => {
		log.warn("backup", `aligning ${bookId} with the text held here failed:`, err);
		return null;
	});
	if (!aligned?.ok) {
		if (aligned) log("backup", `${bookId}: texts too far apart to align (${aligned.reason})`);
		return null;
	}
	const { runs } = aligned;
	return {
		shift: (position, snap) => translateWordPosition(runs, position, snap),
		wordCount: aligned.stats.wordsB,
	};
}
