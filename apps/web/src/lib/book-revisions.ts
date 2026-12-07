import { createHash } from "node:crypto";
import {
	BOOK_REVISIONS_CAPABILITY,
	type BookRevisionMap,
	buildWordIndex,
	type EqualRun,
	FIRST_CONTENT_REV,
	fitsItsText,
	isIdentityMap,
	type RevisionRefusal,
	revisionHashInput,
	type SyncBook,
	tokenizerVersionOf,
	v1Spelling,
} from "@lesefluss/core";
import { and, eq, gt, inArray, isNotNull, lte, ne, notExists, sql } from "drizzle-orm";
import type { DbExecutor } from "~/db";
import { syncBookRevisions, syncBooks } from "~/db/schema";
import type { BookOrigin } from "./origin";

type StoredRow = BookOrigin & {
	contentRev: number;
	textRev: number;
	wordCount: number | null;
	deleted: boolean;
	hasContent: boolean;
	tokenizerVersion: number;
};

/**
 * The revision a pushed book's anchors (position, highlights, bookmarks,
 * sessions, goals) are counted in, or null when the server cannot trust the
 * claim: a revision past the first counts only with its recorded text hash.
 */
export type RevisionClaim = BookOrigin & { rev: number | null };

export type NewRevision = BookOrigin & {
	bookId: string;
	rev: number;
	fromRev: number;
	runs: EqualRun[];
	contentHash: string;
};

/**
 * The push's content claims, minus every one the server must not take, and the
 * revisions this push introduces. Record those with `recordRevisions` once the
 * quota has had its say, so a map never outlives content that was not stored.
 * `textRevs` holds the text revision of each entry whose content lands past the
 * first revision; the server decides it, never the client.
 */
export async function admitContentRevisions(
	exec: DbExecutor,
	userId: string,
	books: SyncBook[],
	origins: ReadonlyMap<string, BookOrigin>,
	capabilities: ReadonlySet<string>,
): Promise<{
	books: SyncBook[];
	introduced: NewRevision[];
	claims: Map<string, RevisionClaim>;
	textRevs: Map<string, number>;
	refused: Map<string, RevisionRefusal>;
}> {
	const capable = capabilities.has(BOOK_REVISIONS_CAPABILITY);
	// A client that does not declare revisions only ever holds the first one.
	const claimed = books.map((book) => (capable ? book : withoutRevisionClaim(book)));
	const stored = await storedRows(
		exec,
		userId,
		claimed.map((b) => b.bookId),
	);
	const originOf = (book: SyncBook): BookOrigin =>
		stored.get(book.bookId) ??
		origins.get(book.bookId) ?? { originUserId: userId, originBookId: book.bookId };
	const hashes = await revisionHashes(
		exec,
		claimed.filter((b) => (b.contentRev ?? FIRST_CONTENT_REV) > FIRST_CONTENT_REV).map(originOf),
	);

	const revised = revisedOrigins(hashes);
	const shared = await booksWithCopies(
		exec,
		userId,
		claimed
			.filter(
				(b) =>
					b.content != null &&
					(b.revisionMap || (b.contentRev ?? FIRST_CONTENT_REV) > FIRST_CONTENT_REV),
			)
			.map((b) => b.bookId),
	);
	let sharedChecksLeft = MAX_SHARED_TEXT_CHECKS;

	const hashOf = contentHasher();
	const pushes = new Map<string, number>();
	for (const book of claimed) pushes.set(book.bookId, (pushes.get(book.bookId) ?? 0) + 1);

	const admitted: SyncBook[] = [];
	const introduced: NewRevision[] = [];
	const caughtUp: CaughtUp[] = [];
	const refused = new Map<string, RevisionRefusal>();
	const refuse = (book: SyncBook, reason: RevisionRefusal) => {
		admitted.push(withoutContent(book));
		if (book.revisionMap) refused.set(book.bookId, reason);
	};
	for (const book of claimed) {
		const row = stored.get(book.bookId);
		// Entries of one book land in separate statements, so a revision is judged
		// only when it is the book's sole entry.
		const ambiguous = (pushes.get(book.bookId) ?? 0) > 1;
		if (book.content == null && !ambiguous && presentsStoredText(book, row, hashes)) {
			admitted.push({ ...book, revisionMap: undefined });
			continue;
		}
		// A copy's text is what was shared, and the owner's revisions are measured
		// against it, so its holder may not replace it, nor recreate it once its row
		// is gone: `catchUpCopies` gives it the owner's text back. Later revisions
		// are fixed by their recorded hash below.
		const copyOrigin = row ?? origins.get(book.bookId);
		const isHeldCopy = copyOrigin !== undefined && copyOrigin.originUserId !== userId;
		const replacesSharedText =
			isHeldCopy &&
			book.content != null &&
			(ambiguous ||
				book.seriesId != null ||
				(book.contentRev ?? FIRST_CONTENT_REV) === FIRST_CONTENT_REV);
		if (replacesSharedText) {
			admitted.push(withoutContent(book));
			continue;
		}
		if (book.content == null || book.deleted || book.seriesId || row?.deleted || ambiguous) {
			admitted.push(withoutRevisionClaim(book));
			continue;
		}
		const rev = book.contentRev ?? FIRST_CONTENT_REV;
		const storedRev = row?.contentRev ?? FIRST_CONTENT_REV;
		if (rev < storedRev) {
			refuse(book, "revision-taken");
			continue;
		}
		if (
			rev === storedRev &&
			row?.hasContent &&
			(book.tokenizerVersion ?? 1) !== row.tokenizerVersion
		) {
			// The tokenizer decides what a word position means, so it is as fixed as the text.
			admitted.push(withoutContent(book));
			continue;
		}
		// Released clients only ever hold the first revision, and its text has
		// always been replaceable; every later one is fixed by its recorded hash.
		if (rev === FIRST_CONTENT_REV) {
			admitted.push({ ...book, revisionMap: undefined });
			continue;
		}
		const origin = originOf(book);
		const contentHash = hashOf(book, book.content);
		const knownHash = hashes.get(revisionKey(origin, rev));
		if (knownHash !== undefined) {
			// A copy catches up to a recorded revision only with its exact text and tokenizer version.
			const takes = knownHash === contentHash && rev > storedRev;
			if (!takes) {
				// The same text again is this device's own revision, already stored.
				if (knownHash === contentHash) admitted.push(withoutContent(book));
				else refuse(book, "revision-taken");
				continue;
			}
			admitted.push({ ...book, revisionMap: undefined });
			caughtUp.push({
				...origin,
				bookId: book.bookId,
				rev,
				storedRev,
				storedTextRev: row?.textRev ?? FIRST_CONTENT_REV,
				contentHash,
			});
			continue;
		}
		const map = book.revisionMap;
		let sharedRefusal: RevisionRefusal | null = null;
		const introduces =
			rev > storedRev && map && canIntroduce(userId, origin, rev, map, book, row, hashes);
		if (introduces && shared.has(book.bookId)) {
			if (sharedChecksLeft <= 0) sharedRefusal = "check-later";
			else if (
				!keepsEnoughOfSharedText(
					map.runs,
					book,
					await storedText(exec, userId, book.bookId, map.fromRev),
				) ||
				(map.fromRev === FIRST_CONTENT_REV &&
					!(await keepsCopiesFirstText(exec, userId, book.bookId, book)))
			) {
				sharedRefusal = "shared-text";
			}
			sharedChecksLeft--;
		}
		if (introduces && !sharedRefusal) {
			admitted.push({ ...book, revisionMap: undefined });
			introduced.push({
				...origin,
				bookId: book.bookId,
				rev,
				fromRev: map.fromRev,
				runs: map.runs,
				contentHash,
			});
		} else if (!shared.has(book.bookId) && startsBaseline(userId, origin, book, row, revised)) {
			admitted.push({ ...book, revisionMap: undefined });
			introduced.push({ ...origin, bookId: book.bookId, rev, fromRev: rev, runs: [], contentHash });
		} else {
			refuse(book, sharedRefusal ?? introductionRefusal(userId, origin, book, rev, storedRev));
		}
	}
	const textRevs = new Map([
		...(await introducedTextRevs(exec, userId, introduced, stored)),
		...(await caughtUpTextRevs(exec, userId, caughtUp)),
	]);
	const introducing = new Set(introduced.map((r) => r.bookId));
	const claims = new Map<string, RevisionClaim>();
	for (const book of claimed) {
		if (book.deleted) continue;
		const origin = originOf(book);
		const rev = trustedRev(book, origin, stored.get(book.bookId), hashes, introducing, hashOf);
		const previous = claims.get(book.bookId);
		claims.set(book.bookId, { ...origin, rev: previous && previous.rev !== rev ? null : rev });
	}
	return { books: admitted, introduced, claims, textRevs, refused };
}

/**
 * An introduced revision keeps the text revision of the one it follows when it
 * is an identity revision: one equal run over the whole text, and the same
 * content hash as the stored text it replaces. Any other is a text change.
 */
async function introducedTextRevs(
	exec: DbExecutor,
	userId: string,
	introduced: NewRevision[],
	stored: ReadonlyMap<string, StoredRow>,
): Promise<Map<string, number>> {
	const textRevs = new Map(introduced.map((r) => [r.bookId, r.rev]));
	const candidates = introduced.filter((r) => {
		const row = stored.get(r.bookId);
		return (
			row?.hasContent &&
			row.contentRev === r.fromRev &&
			row.wordCount != null &&
			isIdentityMap(r.runs, row.wordCount)
		);
	});
	if (candidates.length === 0) return textRevs;
	const texts = await exec
		.select({
			bookId: syncBooks.bookId,
			content: syncBooks.content,
			tokenizerVersion: syncBooks.tokenizerVersion,
			contentRev: syncBooks.contentRev,
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				inArray(
					syncBooks.bookId,
					candidates.map((r) => r.bookId),
				),
			),
		);
	for (const text of texts) {
		const revision = candidates.find((r) => r.bookId === text.bookId);
		const row = stored.get(text.bookId);
		if (!revision || !row || text.content == null || text.contentRev !== revision.fromRev) continue;
		if (nativeRevisionContentHash(text.content, text.tokenizerVersion) === revision.contentHash) {
			textRevs.set(revision.bookId, row.textRev);
		}
	}
	return textRevs;
}

type CaughtUp = BookOrigin & {
	bookId: string;
	rev: number;
	storedRev: number;
	storedTextRev: number;
	contentHash: string;
};

/**
 * A copy catching up to a recorded revision takes its owner's text revision
 * when the owner holds that very revision and the copy's other devices cannot
 * hold an older text under it: the text changed after the copy's stored
 * revision, or the copy already holds this text, and then never below the
 * copy's own text revision, which may count an earlier replaced text. A first
 * revision's text is replaceable, so a copy's may differ from its owner's.
 * Otherwise the text counts as changed at it, which only withholds more.
 */
async function caughtUpTextRevs(
	exec: DbExecutor,
	userId: string,
	caughtUp: CaughtUp[],
): Promise<Map<string, number>> {
	const textRevs = new Map(caughtUp.map((c) => [c.bookId, c.rev]));
	if (caughtUp.length === 0) return textRevs;
	const owners = await exec
		.select({
			userId: syncBooks.userId,
			bookId: syncBooks.bookId,
			contentRev: syncBooks.contentRev,
			textRev: syncBooks.textRev,
		})
		.from(syncBooks)
		.where(
			and(
				inArray(syncBooks.userId, [...new Set(caughtUp.map((c) => c.originUserId))]),
				inArray(syncBooks.bookId, [...new Set(caughtUp.map((c) => c.originBookId))]),
				eq(syncBooks.deleted, false),
			),
		);
	const sameText: (CaughtUp & { textRev: number })[] = [];
	for (const c of caughtUp) {
		const owner = owners.find(
			(o) => o.userId === c.originUserId && o.bookId === c.originBookId && o.contentRev === c.rev,
		);
		if (!owner) continue;
		if (owner.textRev > c.storedRev) textRevs.set(c.bookId, owner.textRev);
		else sameText.push({ ...c, textRev: owner.textRev });
	}
	if (sameText.length === 0) return textRevs;
	const held = await exec
		.select({
			bookId: syncBooks.bookId,
			content: syncBooks.content,
			tokenizerVersion: syncBooks.tokenizerVersion,
		})
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.userId, userId),
				inArray(
					syncBooks.bookId,
					sameText.map((c) => c.bookId),
				),
			),
		);
	for (const text of held) {
		const c = sameText.find((t) => t.bookId === text.bookId);
		if (
			c &&
			text.content != null &&
			nativeRevisionContentHash(text.content, text.tokenizerVersion) === c.contentHash
		) {
			textRevs.set(c.bookId, Math.max(c.storedTextRev, c.textRev));
		}
	}
	return textRevs;
}

/** `revisionContentHash` on node's native sha256, same output. */
export function nativeRevisionContentHash(content: string, tokenizerVersion?: number | null) {
	return createHash("sha256")
		.update(revisionHashInput(content, tokenizerVersion), "utf8")
		.digest("hex");
}

type ContentHasher = (book: SyncBook, content: string) => string;

/**
 * The native content hash, once per entry: a push may
 * carry many books of up to the content limit, and every one is hashed before
 * the quota has had its say.
 */
function contentHasher(): ContentHasher {
	const hashes = new WeakMap<SyncBook, string>();
	return (book, content) => {
		let hash = hashes.get(book);
		if (hash === undefined) {
			hash = nativeRevisionContentHash(content, book.tokenizerVersion);
			hashes.set(book, hash);
		}
		return hash;
	};
}

/**
 * The client's revision of this book, if the server can tell which text it
 * means: the first, one this push introduces, or a recorded one whose hash
 * the entry presents, from its content or its `contentHash`. A chapter row
 * only ever has the first. Words counted by another tokenizer than the row's,
 * in the row's own revision, mean other words.
 */
function trustedRev(
	book: SyncBook,
	origin: BookOrigin,
	row: StoredRow | undefined,
	hashes: ReadonlyMap<string, string>,
	introducing: ReadonlySet<string>,
	hashOf: ContentHasher,
): number | null {
	const rev = book.contentRev ?? FIRST_CONTENT_REV;
	const otherTokenizer =
		row?.hasContent &&
		!book.seriesId &&
		rev === row.contentRev &&
		book.tokenizerVersion !== undefined &&
		book.tokenizerVersion !== row.tokenizerVersion;
	if (otherTokenizer && !introducing.has(book.bookId)) return null;
	if (rev === FIRST_CONTENT_REV) return rev;
	if (book.seriesId) return null;
	if (introducing.has(book.bookId)) return rev;
	const presented = book.content != null ? hashOf(book, book.content) : book.contentHash;
	return presented !== undefined && presented === hashes.get(revisionKey(origin, rev)) ? rev : null;
}

/**
 * A content-less entry that names the stored revision past the first by its
 * recorded hash: its count, size and chapters describe the stored text, so it
 * keeps its revision and the merge rules take them.
 */
function presentsStoredText(
	book: SyncBook,
	row: StoredRow | undefined,
	hashes: ReadonlyMap<string, string>,
): boolean {
	const rev = book.contentRev ?? FIRST_CONTENT_REV;
	if (book.deleted || book.seriesId || !row?.hasContent || row.deleted) return false;
	if (rev === FIRST_CONTENT_REV || rev !== row.contentRev || book.contentHash === undefined) {
		return false;
	}
	return book.contentHash === hashes.get(revisionKey(row, rev));
}

/**
 * Only the origin's owner introduces a revision, and only as the direct
 * successor of one the origin already has, so every revision stays reachable
 * through stored maps from the origin's first revision or its baseline. A map is no larger than the text it maps
 * onto, and the owner's stored maps count against the content quota.
 */
function canIntroduce(
	userId: string,
	origin: BookOrigin,
	rev: number,
	map: BookRevisionMap,
	book: SyncBook,
	row: StoredRow | undefined,
	hashes: ReadonlyMap<string, string>,
): boolean {
	if (map.fromRev !== rev - 1) return false;
	if (origin.originUserId !== userId || origin.originBookId !== book.bookId) return false;
	if (map.fromRev > FIRST_CONTENT_REV && !hashes.has(revisionKey(origin, map.fromRev)))
		return false;
	const { wordCount } = book;
	if (wordCount == null || wordCount > (book.content?.length ?? 0)) return false;
	if (!fitsItsText(map.runs, book.content ?? "")) return false;
	const last = map.runs.at(-1);
	// With no surviving word every anchor would land on word 0.
	if (!last) return false;
	if (last.to + last.length > wordCount) return false;
	return !(row?.wordCount != null && last.from + last.length > row.wordCount);
}

function introductionRefusal(
	userId: string,
	origin: BookOrigin,
	book: SyncBook,
	rev: number,
	storedRev: number,
): RevisionRefusal {
	if (origin.originUserId !== userId || origin.originBookId !== book.bookId) return "not-owner";
	return rev <= storedRev ? "revision-taken" : "invalid-map";
}

/**
 * A revision past the first for an origin with no recorded revision left (Clear
 * cloud data, a tombstone purge) starts it again from the pushed text: nothing
 * stored counts words of another text, since the account holds no row of it;
 * the caller rules out a copy in another account. It is recorded with no map
 * leading to it.
 */
function startsBaseline(
	userId: string,
	origin: BookOrigin,
	book: SyncBook,
	row: StoredRow | undefined,
	revised: ReadonlySet<string>,
): boolean {
	if (row || revised.has(revisionsOf(origin))) return false;
	if (origin.originUserId !== userId || origin.originBookId !== book.bookId) return false;
	const { wordCount } = book;
	return wordCount != null && wordCount <= (book.content?.length ?? 0);
}

/** The origins among `hashes` with any recorded revision, by `revisionsOf`. */
function revisedOrigins(hashes: ReadonlyMap<string, string>): Set<string> {
	return new Set([...hashes.keys()].map((key) => key.slice(0, key.lastIndexOf("\0"))));
}

function revisionsOf(origin: BookOrigin): string {
	return `${origin.originUserId}\0${origin.originBookId}`;
}

/**
 * Copies follow their owner's revisions, so a shared book's revision must keep
 * at least this share of the words of the text it maps from: an edition, never a
 * different book. Measured against that one revision only, so a series of pushes can
 * still walk a copy away from what was shared.
 */
const MIN_SHARED_COVERAGE = 0.5;

// Each check tokenizes two whole texts; the rest of a push's shared revisions wait for the next push.
const MAX_SHARED_TEXT_CHECKS = 3;

type StoredText = { content: string; tokenizerVersion: number };

/**
 * The map's runs are the client's claim, so the kept words are counted only
 * where both texts hold the same word.
 */
export function keepsEnoughOfSharedText(
	runs: readonly EqualRun[],
	book: SyncBook,
	stored: StoredText | undefined,
): boolean {
	if (!stored || book.content == null) return false;
	const beforeVersion = tokenizerVersionOf(stored.tokenizerVersion);
	const afterVersion = tokenizerVersionOf(book.tokenizerVersion);
	const before = buildWordIndex(stored.content, beforeVersion);
	const after = buildWordIndex(book.content, afterVersion);
	const spell = spellingFor(beforeVersion, afterVersion);
	let kept = 0;
	for (const run of runs) {
		for (let i = 0; i < run.length; i++) {
			const word = before[run.from + i]?.word;
			const next = after[run.to + i]?.word;
			if (word !== undefined && next !== undefined && word === spell(next)) kept++;
		}
	}
	return kept >= MIN_SHARED_COVERAGE * before.length;
}

/**
 * How a word of the newer text is spelled for comparing with the older one.
 * A v1 word holds `v1Spelling`, so a v2 word is compared in that spelling.
 * Only that direction folds: the older text's words and their count stay as
 * they are, so the fold can only find a word kept, never shrink what must be
 * kept.
 */
function spellingFor(beforeVersion: number, afterVersion: number): Spelling {
	return beforeVersion === 1 && afterVersion === 2 ? v1Spelling : asSpelled;
}

const asSpelled = (word: string) => word;

// Copies hold the first revision's text as it was when each was shared; more distinct texts than this is not one book.
const MAX_COPY_FIRST_TEXTS = 3;

/**
 * Words of `text` as a bag, case and punctuation folded so that texts counted
 * by different tokenizers still compare.
 */
function wordBag(
	text: string,
	tokenizerVersion: number | null | undefined,
	spell: Spelling = asSpelled,
): Map<string, number> {
	const bag = new Map<string, number>();
	for (const { word } of buildWordIndex(text, tokenizerVersionOf(tokenizerVersion))) {
		const folded = spell(word)
			.toLowerCase()
			.replace(/[^\p{L}\p{N}]/gu, "");
		if (folded) bag.set(folded, (bag.get(folded) ?? 0) + 1);
	}
	return bag;
}

/**
 * The owner's first revision is replaceable, so it says nothing of what was
 * shared: a revision from it must also keep the words every live copy holds of
 * that revision, or a replaced text raised to revision 2 would swap the
 * copies' book. Counted as a bag of words, since the copies' texts have no map.
 */
async function keepsCopiesFirstText(
	exec: DbExecutor,
	userId: string,
	bookId: string,
	book: SyncBook,
): Promise<boolean> {
	if (book.content == null) return false;
	const copyText = and(
		eq(syncBooks.originUserId, userId),
		eq(syncBooks.originBookId, bookId),
		ne(syncBooks.userId, userId),
		eq(syncBooks.deleted, false),
		eq(syncBooks.contentRev, FIRST_CONTENT_REV),
		isNotNull(syncBooks.content),
	);
	const digests = await exec
		.selectDistinct({ digest: sql<string>`md5(${syncBooks.content})` })
		.from(syncBooks)
		.where(copyText)
		.limit(MAX_COPY_FIRST_TEXTS + 1);
	if (digests.length > MAX_COPY_FIRST_TEXTS) return false;
	const afterBag = wordBagsOf(book);
	for (const { digest } of digests) {
		const [copy] = await exec
			.select({ content: syncBooks.content, tokenizerVersion: syncBooks.tokenizerVersion })
			.from(syncBooks)
			.where(and(copyText, sql`md5(${syncBooks.content}) = ${digest}`))
			.limit(1);
		if (!copy?.content) continue;
		if (
			!keepsEnoughOfCopy(
				{ content: copy.content, tokenizerVersion: copy.tokenizerVersion },
				book,
				afterBag,
			)
		)
			return false;
	}
	return true;
}

type Spelling = (word: string) => string;

/** The pushed text's word bag in each spelling a copy asks for, built once per spelling. */
function wordBagsOf(book: SyncBook): (spell: Spelling) => Map<string, number> {
	const bags = new Map<Spelling, Map<string, number>>();
	return (spell) => {
		const cached = bags.get(spell);
		if (cached) return cached;
		const bag = wordBag(book.content ?? "", book.tokenizerVersion, spell);
		bags.set(spell, bag);
		return bag;
	};
}

export function keepsEnoughOfCopy(
	copy: StoredText,
	book: SyncBook,
	afterBag = wordBagsOf(book),
): boolean {
	const spell = spellingFor(
		tokenizerVersionOf(copy.tokenizerVersion),
		tokenizerVersionOf(book.tokenizerVersion),
	);
	const after = afterBag(spell);
	let total = 0;
	let kept = 0;
	for (const [word, count] of wordBag(copy.content, copy.tokenizerVersion)) {
		total += count;
		kept += Math.min(count, after.get(word) ?? 0);
	}
	return kept >= MIN_SHARED_COVERAGE * total;
}

/** Which of the user's own books have a live copy in another account. */
async function booksWithCopies(
	exec: DbExecutor,
	userId: string,
	bookIds: string[],
): Promise<Set<string>> {
	if (bookIds.length === 0) return new Set();
	const rows = await exec
		.selectDistinct({ bookId: syncBooks.originBookId })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.originUserId, userId),
				inArray(syncBooks.originBookId, bookIds),
				ne(syncBooks.userId, userId),
				eq(syncBooks.deleted, false),
			),
		);
	return new Set(rows.map((r) => r.bookId));
}

/**
 * The text at `rev`, the one the pushed words are counted against: the owner's,
 * else, after the owner cleared the cloud, a copy's: a revision is measured
 * against what was shared.
 */
async function storedText(
	exec: DbExecutor,
	userId: string,
	bookId: string,
	rev: number,
): Promise<StoredText | undefined> {
	const [own] = await exec
		.select({
			content: syncBooks.content,
			tokenizerVersion: syncBooks.tokenizerVersion,
			contentRev: syncBooks.contentRev,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), eq(syncBooks.bookId, bookId)));
	const [row] =
		own?.content != null && own.contentRev === rev
			? [own]
			: await exec
					.select({ content: syncBooks.content, tokenizerVersion: syncBooks.tokenizerVersion })
					.from(syncBooks)
					.where(
						and(
							eq(syncBooks.originUserId, userId),
							eq(syncBooks.originBookId, bookId),
							ne(syncBooks.userId, userId),
							eq(syncBooks.deleted, false),
							eq(syncBooks.contentRev, rev),
							isNotNull(syncBooks.content),
						),
					)
					.limit(1);
	return row?.content == null
		? undefined
		: { content: row.content, tokenizerVersion: row.tokenizerVersion };
}

/**
 * What each introduced map adds to its book's quota charge if its content lands,
 * in the bytes `contentUsage` measures: Postgres prints jsonb with ": " and ", ".
 */
export function revisionMapBytes(introduced: NewRevision[]): Map<string, number> {
	return new Map(introduced.map((r) => [r.bookId, jsonbTextBytes(r.runs)]));
}

function jsonbTextBytes(runs: EqualRun[]): number {
	return JSON.stringify(runs).replaceAll(":", ": ").replaceAll(",", ", ").length;
}

/**
 * Deletes the revisions of every origin of these owners (all owners when
 * omitted) that no live book row reads any more. Revisions have no foreign key
 * because copies outlive their owner's row, so whatever removes book rows
 * calls this after.
 */
export async function purgeOrphanRevisions(
	exec: DbExecutor,
	originUserIds?: readonly string[],
): Promise<void> {
	if (originUserIds?.length === 0) return;
	const live = exec
		.select({ one: sql`1` })
		.from(syncBooks)
		.where(
			and(
				eq(syncBooks.originUserId, syncBookRevisions.originUserId),
				eq(syncBooks.originBookId, syncBookRevisions.originBookId),
				eq(syncBooks.deleted, false),
			),
		);
	await exec
		.delete(syncBookRevisions)
		.where(
			and(
				originUserIds && inArray(syncBookRevisions.originUserId, [...new Set(originUserIds)]),
				notExists(live),
			),
		);
}

/**
 * Stores the maps of introduced revisions whose content the push actually
 * writes, and returns those revisions: the ones the client may now take in.
 */
export async function recordRevisions(
	exec: DbExecutor,
	introduced: NewRevision[],
	written: SyncBook[],
): Promise<NewRevision[]> {
	const writes = new Set(
		written.filter((b) => b.content != null && !b.deleted && !b.seriesId).map((b) => b.bookId),
	);
	const recorded = introduced.filter((r) => writes.has(r.bookId));
	if (recorded.length === 0) return [];
	await exec
		.insert(syncBookRevisions)
		.values(recorded.map(({ bookId: _, ...revision }) => revision))
		.onConflictDoNothing();
	return recorded;
}

function withoutRevisionClaim(book: SyncBook): SyncBook {
	return { ...book, contentRev: undefined, revisionMap: undefined };
}

/**
 * The entry without its text and all that describes it, so the stored row's
 * size, count, tokenizer and revision still match the text it holds.
 */
export function withoutContent(book: SyncBook): SyncBook {
	return {
		...withoutRevisionClaim(book),
		content: undefined,
		chapters: undefined,
		linkRanges: undefined,
		markup: undefined,
		tokenizerVersion: undefined,
		fileSize: null,
		wordCount: null,
	};
}

/** A revision row that is a map; a baseline's (`fromRev = rev`) maps nothing onto it. */
export const leadsFromPrevious = sql`${syncBookRevisions.fromRev} = ${syncBookRevisions.rev} - 1`;

export function revisionKey(origin: BookOrigin, rev: number): string {
	return `${revisionsOf(origin)}\0${rev}`;
}

async function storedRows(
	exec: DbExecutor,
	userId: string,
	bookIds: string[],
): Promise<Map<string, StoredRow>> {
	if (bookIds.length === 0) return new Map();
	const rows = await exec
		.select({
			bookId: syncBooks.bookId,
			originUserId: syncBooks.originUserId,
			originBookId: syncBooks.originBookId,
			contentRev: syncBooks.contentRev,
			textRev: syncBooks.textRev,
			wordCount: syncBooks.wordCount,
			deleted: syncBooks.deleted,
			hasContent: sql<boolean>`${syncBooks.content} IS NOT NULL`,
			tokenizerVersion: syncBooks.tokenizerVersion,
		})
		.from(syncBooks)
		.where(and(eq(syncBooks.userId, userId), inArray(syncBooks.bookId, bookIds)));
	return new Map(rows.map((r) => [r.bookId, r]));
}

/** Content hash of every recorded revision of these origins, by `revisionKey`. */
export async function revisionHashes(
	exec: DbExecutor,
	origins: BookOrigin[],
): Promise<Map<string, string>> {
	if (origins.length === 0) return new Map();
	const wanted = new Set(origins.map((o) => revisionKey(o, 0)));
	const rows = await exec
		.select({
			originUserId: syncBookRevisions.originUserId,
			originBookId: syncBookRevisions.originBookId,
			rev: syncBookRevisions.rev,
			contentHash: syncBookRevisions.contentHash,
		})
		.from(syncBookRevisions)
		.where(
			and(
				inArray(syncBookRevisions.originUserId, [...new Set(origins.map((o) => o.originUserId))]),
				inArray(syncBookRevisions.originBookId, [...new Set(origins.map((o) => o.originBookId))]),
			),
		);
	return new Map(
		rows
			.filter((r) => wanted.has(revisionKey(r, 0)))
			.map((r) => [revisionKey(r, r.rev), r.contentHash]),
	);
}

/**
 * The maps that carry positions of `fromRev` to `toRev`, oldest first, for
 * `translateThroughRevisions`; null when the origin lacks one of them.
 */
export async function revisionMapsBetween(
	exec: DbExecutor,
	origin: BookOrigin,
	fromRev: number,
	toRev: number,
): Promise<EqualRun[][] | null> {
	if (toRev <= fromRev) return [];
	const rows = await exec
		.select({ rev: syncBookRevisions.rev, runs: syncBookRevisions.runs })
		.from(syncBookRevisions)
		.where(
			and(
				eq(syncBookRevisions.originUserId, origin.originUserId),
				eq(syncBookRevisions.originBookId, origin.originBookId),
				gt(syncBookRevisions.rev, fromRev),
				lte(syncBookRevisions.rev, toRev),
				leadsFromPrevious,
			),
		)
		.orderBy(syncBookRevisions.rev);
	return rows.length === toRev - fromRev ? rows.map((r) => r.runs) : null;
}
