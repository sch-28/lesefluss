// @vitest-environment node
//
// The revision drill (LESE-80.3): a book is re-imported with a changed importer
// as a new revision, twice, and every anchor is checked against the words
// themselves, not against hand-computed positions. Skipped when DATABASE_URL is
// unset; point it at a throwaway database.
import { randomUUID } from "node:crypto";
import { extractParagraphs } from "@lesefluss/book-import/utils/dom-paragraphs";
import {
	alignTexts,
	type EqualRun,
	type SyncBook,
	type SyncHighlight,
	type SyncPayload,
	type SyncResponse,
	shiftedRange,
	type TokenizerVersion,
	translatorBetweenRevisions,
	WordIndex,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { Window } from "happy-dom";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	buddyRead,
	socialHandle,
	socialNotification,
	syncBookCopy,
	syncBookmarks,
	syncBookRevisions,
	syncBooks,
	syncHighlights,
	syncReadingSessions,
} from "~/db/schema";
import { getDiscussion, postComment } from "~/lib/social/buddy-read-discussion";
import {
	createBuddyRead,
	getBuddyRead,
	getBuddyReadProgress,
	respondToBuddyReadInvite,
} from "~/lib/social/buddy-reads";
import { createFriendship } from "~/lib/social/friends";
import { claimHandle } from "~/lib/social/handle";
import { listInbox } from "~/lib/social/inbox";
import { liveChecks, reportLive, snapshotFor, stopLive } from "~/lib/social/live";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const REVS = { "X-Sync-Capabilities": "book-revisions" };

const SOURCE_HTML = `<!DOCTYPE html><html><body>
<h1>Chapter One<br/>The Harbour</h1>
<p>The fog came in from the sea before dawn, and the harbour bells rang the hour as they always did.</p>
<p>Mara walked the length of the pier and counted the boats, and the boats did not answer.</p>
<p class="pagenum">12</p>
<p>She kept a lantern in her left hand and a letter in her right,<br/>and the letter was not hers to read.</p>
<aside><p>The harbour master's log for that week is lost.</p></aside>
<p>At the end of the pier the old ferryman waited by the lantern post, and the lantern post leaned toward the water.</p>
<figure><img src="map.png" alt=""/><figcaption>A map of the harbour drawn in the old style.</figcaption></figure>
<p>"You are late," he said, and the fog took the words before they reached her.</p>
<h2>The Letter</h2>
<p>The letter was folded twice and sealed with green wax, and the wax had cracked along one edge.</p>
<p class="pagenum">13</p>
<p>Mara read the first line under the lantern<br/>and then she read it again, because the first line was her own name.</p>
<table><tr><td>Tide</td><td>High at six</td></tr><tr><td>Wind</td><td>From the east</td></tr></table>
<p>The ferryman untied the boat and the boat drifted out into the fog with both of them aboard.</p>
</body></html>`;

function parseBody(html: string): Element {
	const window = new Window();
	const doc = new window.DOMParser().parseFromString(html, "text/html");
	return doc.body as unknown as Element;
}

function retag(el: Element, tag: string): Element {
	const replacement = el.ownerDocument.createElement(tag);
	while (el.firstChild) replacement.appendChild(el.firstChild);
	el.replaceWith(replacement);
	return replacement;
}

/** Today's importer: glues the words around a `<br>` and drops asides, figure captions and tables. */
function importWithCurrentImporter(html: string): string {
	return extractParagraphs(parseBody(html));
}

/**
 * The changed importer: puts a space at `<br>`, keeps figure captions, table
 * rows and optionally asides, and drops page-number paragraphs.
 */
function importChanged(html: string, opts: { keepAsides: boolean }): string {
	const body = parseBody(html);
	const doc = body.ownerDocument;
	for (const br of Array.from(body.querySelectorAll("p br")))
		br.replaceWith(doc.createTextNode(" "));
	for (const p of Array.from(body.querySelectorAll("p.pagenum"))) p.remove();
	if (opts.keepAsides) {
		for (const aside of Array.from(body.querySelectorAll("aside"))) retag(aside, "div");
	}
	for (const figure of Array.from(body.querySelectorAll("figure"))) {
		for (const caption of Array.from(figure.querySelectorAll("figcaption"))) retag(caption, "p");
		retag(figure, "div");
	}
	for (const table of Array.from(body.querySelectorAll("table"))) {
		const rows = Array.from(table.querySelectorAll("tr")).map((tr) => {
			const p = doc.createElement("p");
			p.textContent = Array.from(tr.children)
				.map((cell) => cell.textContent?.trim() ?? "")
				.join(" ");
			return p;
		});
		table.replaceWith(...rows);
	}
	return extractParagraphs(body);
}

/** Revision 2: the importer changed once. */
const importWithChangedImporter = (html: string) => importChanged(html, { keepAsides: true });

/** Revision 3: changed again, asides dropped once more. */
const importWithThirdImporter = (html: string) => importChanged(html, { keepAsides: false });

function alignRevisions(from: Revision, to: Revision): EqualRun[] {
	const result = alignTexts({ text: from.content }, { text: to.content });
	if (!result.ok) throw new Error(result.message);
	return result.runs;
}

type Revision = { content: string; index: WordIndex; words: string[] };

function revisionOf(content: string, tokenizerVersion: TokenizerVersion = 1): Revision {
	const index = WordIndex.build(content, tokenizerVersion);
	return { content, index, words: index.listEntries().map((e) => e.word) };
}

/** The word `offset` words into the one place `phrase` occurs; fails when it occurs elsewhere too. */
function wordIn(rev: Revision, phrase: string, offset = 0): number {
	const needle = revisionOf(phrase).words;
	const hits: number[] = [];
	for (let i = 0; i + needle.length <= rev.words.length; i++) {
		if (needle.every((w, k) => rev.words[i + k] === w)) hits.push(i);
	}
	expect(hits, `"${phrase}" occurs once`).toHaveLength(1);
	return (hits[0] as number) + offset;
}

function wordsAt(rev: Revision, start: number, count: number): string {
	return rev.words.slice(start, start + count).join(" ");
}

type Span = { startWord: number; startCharInWord: number; endWord: number; endCharInWord: number };

/** The text a highlight covers, from its first character to its last. */
function textOf(rev: Revision, span: Span): string {
	return rev.content.slice(
		rev.index.charOf(span.startWord) + span.startCharInWord,
		rev.index.charOf(span.endWord) + span.endCharInWord,
	);
}

// Each step builds on the state the steps before it left, so the order is part of the drill.
describe.skipIf(!hasDb).sequential("revision drill: re-imports with a changed importer", () => {
	const run = randomUUID().slice(0, 8);
	const alice = `test-drill-a-${run}`;
	const bob = `test-drill-b-${run}`;
	const all = [alice, bob];
	const BOOK = randomUUID().replace(/-/g, "").slice(0, 8);

	const rev1 = revisionOf(importWithCurrentImporter(SOURCE_HTML));
	const rev2 = revisionOf(importWithChangedImporter(SOURCE_HTML));
	const rev3 = revisionOf(importWithThirdImporter(SOURCE_HTML));
	const map2 = { fromRev: 1, runs: alignRevisions(rev1, rev2) };
	const map3 = { fromRev: 2, runs: alignRevisions(rev2, rev3) };

	const READING_AT = "drifted out into the fog";
	const SPAN = { from: "lantern post leaned", to: "toward the water." };
	const COMMENT_ON = "sealed with green wax,";
	const SESSION = { from: "the old ferryman waited", to: "her own name." };
	const RELAYED_AT = "The ferryman untied";
	const BOB_SPAN = { from: "both of them", to: "them aboard." };

	const spanIn = (rev: Revision): Span => ({
		startWord: wordIn(rev, SPAN.from),
		startCharInWord: 2,
		endWord: wordIn(rev, SPAN.to, 2),
		endCharInWord: 5,
	});
	const bobSpanIn = (rev: Revision): Span => ({
		startWord: wordIn(rev, BOB_SPAN.from),
		startCharInWord: 0,
		endWord: wordIn(rev, BOB_SPAN.to, 1),
		endCharInWord: 6,
	});

	let bobBook = "";
	let buddyReadId = "";

	type Push = Partial<Omit<SyncPayload, "books">> & { books?: SyncBook[] };

	async function push(as: string, body: Push, headers: Record<string, string> = {}) {
		const payload: SyncPayload = {
			books: [],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
			...body,
		};
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...headers },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
	}

	async function pull(as: string, headers: Record<string, string>): Promise<SyncResponse> {
		const res = await syncHandlers.GET({
			request: new Request("https://lesefluss.test/api/sync", { headers }),
			context: { user: { id: as } },
		});
		expect(res.ok).toBe(true);
		return res.json();
	}

	function book(rev: Revision, overrides: Partial<SyncBook> = {}): SyncBook {
		return {
			bookId: BOOK,
			title: "The Harbour",
			author: null,
			fileSize: rev.content.length,
			wordCount: rev.index.wordCount,
			wordPosition: 0,
			content: rev.content,
			chapterStatus: "fetched",
			deleted: false,
			updatedAt: 1_000,
			...overrides,
		};
	}

	function highlight(id: string, span: Span, rev: Revision, bookId = BOOK): SyncHighlight {
		return {
			highlightId: id,
			bookId,
			...span,
			color: "yellow",
			note: null,
			text: textOf(rev, span),
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	/**
	 * Highlights travel as a full snapshot, so the re-importing app sends its own,
	 * moved onto the new revision the way its revision intake moves them.
	 */
	function movedByApp(highlights: SyncHighlight[], map: { fromRev: number; runs: EqualRun[] }) {
		const toRev = map.fromRev + 1;
		const shift = translatorBetweenRevisions(new Map([[toRev, map.runs]]), map.fromRev, toRev);
		if (!shift) throw new Error("the drill's map is missing");
		return highlights.map((h) => {
			const { anchorSnapped: _, ...moved } = shiftedRange(shift, h);
			return { ...h, ...moved };
		});
	}

	// One end of each sits in a page number the changed importer drops.
	const startInDropped = (rev: Revision): Span => ({
		startWord: wordIn(rev, "12"),
		startCharInWord: 1,
		endWord: wordIn(rev, "She kept a lantern", 3),
		endCharInWord: 3,
	});
	const endInDropped = (rev: Revision): Span => ({
		startWord: wordIn(rev, "cracked along"),
		startCharInWord: 2,
		endWord: wordIn(rev, "13"),
		endCharInWord: 2,
	});

	const aliceRev1Highlights = () => [
		highlight("h-span", spanIn(rev1), rev1),
		highlight("h-start-dropped", startInDropped(rev1), rev1),
		highlight("h-end-dropped", endInDropped(rev1), rev1),
	];

	async function storedPosition() {
		const [row] = await db
			.select({ wordPosition: syncBooks.wordPosition, contentRev: syncBooks.contentRev })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, alice), eq(syncBooks.bookId, BOOK)));
		return row;
	}

	async function storedHighlight(id: string, of = alice) {
		const [row] = await db
			.select()
			.from(syncHighlights)
			.where(and(eq(syncHighlights.userId, of), eq(syncHighlights.highlightId, id)));
		return row;
	}

	async function storedSession() {
		const [row] = await db
			.select()
			.from(syncReadingSessions)
			.where(eq(syncReadingSessions.userId, alice));
		return row;
	}

	async function storedBookmark() {
		const [row] = await db.select().from(syncBookmarks).where(eq(syncBookmarks.userId, alice));
		return row;
	}

	async function commentFor(userId: string) {
		const page = await getDiscussion(userId, buddyReadId);
		return page.items.find((i) => i.kind === "comment") as unknown as Span;
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
		await claimHandle(alice, `drilla_${run}`, "alice");
		await claimHandle(bob, `drillb_${run}`, "bob");
		await db.transaction((tx) => createFriendship(tx, alice, bob, new Date()));

		await push(
			alice,
			{
				books: [book(rev1, { wordPosition: wordIn(rev1, READING_AT, 4) })],
				highlights: aliceRev1Highlights(),
				readingSessions: [
					{
						sessionId: "s",
						bookId: BOOK,
						mode: "scroll",
						startedAt: 1_000,
						endedAt: 2_000,
						durationMs: 1_000,
						wordsRead: 60,
						startWord: wordIn(rev1, SESSION.from),
						endWord: wordIn(rev1, SESSION.to, 2),
						furthestWord: null,
						wpmAvg: 200,
						updatedAt: 1_000,
					},
				],
				bookmarks: [
					{
						bookmarkId: "b-glued",
						bookId: BOOK,
						word: wordIn(rev1, "right,and"),
						label: null,
						deleted: false,
						createdAt: 1_000,
						updatedAt: 1_000,
					},
				],
			},
			REVS,
		);

		({ buddyReadId } = await createBuddyRead(alice, { bookId: BOOK, inviteeIds: [bob] }));
		const invite = (await listInbox(bob, null)).items.find(
			(i) => i.subject?.kind === "buddy_read_invite" && i.subject.buddyReadId === buddyReadId,
		);
		const inviteId = invite?.subject?.kind === "buddy_read_invite" ? invite.subject.inviteId : "";
		bobBook = (await respondToBuddyReadInvite(bob, inviteId, "accept")).bookId ?? "";
		await push(bob, {
			books: [
				book(rev1, {
					bookId: bobBook,
					content: undefined,
					wordPosition: wordIn(rev1, READING_AT),
					updatedAt: Date.now() + 60_000,
				}),
			],
			highlights: [
				highlight("h-bob", bobSpanIn(rev1), rev1, bobBook),
				highlight("h-bob-dropped", endInDropped(rev1), rev1, bobBook),
			],
		});
		await postComment(bob, {
			buddyReadId,
			anchor: {
				kind: "range",
				startWord: wordIn(rev1, COMMENT_ON, 2),
				startCharInWord: 0,
				endWord: wordIn(rev1, COMMENT_ON, 3),
				endCharInWord: 3,
			},
			body: "green wax again",
		});

		// The book entry is older than the stored position and no session or
		// bookmark travels with the re-import, so those land where the server's
		// remap puts them.
		await push(
			alice,
			{
				books: [book(rev2, { contentRev: 2, revisionMap: map2, updatedAt: 500 })],
				highlights: movedByApp(aliceRev1Highlights(), map2),
			},
			REVS,
		);
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(buddyRead).where(inArray(buddyRead.originUserId, all));
		await db.delete(socialNotification).where(inArray(socialNotification.recipientId, all));
		await db.delete(syncHighlights).where(inArray(syncHighlights.userId, all));
		await db.delete(syncReadingSessions).where(inArray(syncReadingSessions.userId, all));
		await db.delete(syncBookmarks).where(inArray(syncBookmarks.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
		await db.delete(user).where(inArray(user.id, all));
		await db
			.delete(socialHandle)
			.where(inArray(socialHandle.handle, [`drilla_${run}`, `drillb_${run}`]));
	});

	test("each changed importer renumbers the words every anchor sits on", () => {
		expect(rev1.words).toContain("right,and");
		expect(rev2.words).not.toContain("right,and");
		expect(rev1.words).not.toContain("log");
		expect(rev2.words).toContain("log");
		expect(rev3.words).not.toContain("log");
		expect(rev2.words).not.toContain("12");
		expect(rev2.words).not.toContain("13");
		for (const phrase of [READING_AT, SPAN.from, COMMENT_ON, SESSION.from, RELAYED_AT]) {
			expect(wordIn(rev2, phrase), `"${phrase}" moves in revision 2`).not.toBe(
				wordIn(rev1, phrase),
			);
			expect(wordIn(rev3, phrase), `"${phrase}" moves in revision 3`).not.toBe(
				wordIn(rev2, phrase),
			);
		}
	});

	test("the reading position lands on the same word", async () => {
		const row = await storedPosition();
		expect(row?.contentRev).toBe(2);
		expect(row?.wordPosition).toBe(wordIn(rev2, READING_AT, 4));
		expect(wordsAt(rev2, (row?.wordPosition ?? 0) - 4, 5)).toBe(READING_AT);
	});

	test("a highlight the re-importing app moves covers the same text", async () => {
		const row = await storedHighlight("h-span");
		expect(row).toMatchObject({ ...spanIn(rev2), anchorSnapped: false, deleted: false });
		expect(textOf(rev2, row as Span)).toBe(textOf(rev1, spanIn(rev1)));
	});

	test("a reading session that starts after a change spans the same words", async () => {
		expect(await storedSession()).toMatchObject({
			startWord: wordIn(rev2, SESSION.from),
			endWord: wordIn(rev2, SESSION.to, 2),
		});
	});

	test("a highlight edge inside dropped text moves inward and the server flags it", async () => {
		// The app cannot send the flag: it is set by the server's own remap.
		const start = await storedHighlight("h-start-dropped");
		expect(start).toMatchObject({
			startWord: wordIn(rev2, "She kept"),
			startCharInWord: 0,
			anchorSnapped: true,
			deleted: false,
		});
		expect(textOf(rev2, start as Span)).toBe("She kept a lan");

		const end = await storedHighlight("h-end-dropped");
		expect(end).toMatchObject({
			startWord: wordIn(rev2, "cracked along"),
			startCharInWord: 2,
			endWord: wordIn(rev2, "one edge.", 1),
			endCharInWord: 0,
			anchorSnapped: true,
			deleted: false,
		});
	});

	test("a bookmark on a word the changed importer split lands on its first half", async () => {
		const b = await storedBookmark();
		expect(b?.anchorSnapped).toBe(false);
		expect(b?.word).toBe(wordIn(rev2, "right, and"));
	});

	test("a buddy comment made on revision 1 sits on the same words for the host on revision 2", async () => {
		expect(textOf(rev2, await commentFor(alice))).toBe("green wax");
		// bob's copy stays on revision 1 until his client can read revisions.
		expect(textOf(rev1, await commentFor(bob))).toBe("green wax");
	});

	test("buddy progress markers sit on the same words for members on revisions 1 and 2", async () => {
		const bobForAlice = (await getBuddyReadProgress(alice, buddyReadId)).participants[0];
		expect(bobForAlice?.wordPosition).toBe(wordIn(rev2, READING_AT));
		const aliceForBob = (await getBuddyReadProgress(bob, buddyReadId)).participants[0];
		expect(aliceForBob?.wordPosition).toBe(wordIn(rev1, READING_AT, 4));
		const detail = await getBuddyRead(alice, buddyReadId);
		expect(detail.participants.find((p) => !p.isSelf)?.wordPosition).toBe(wordIn(rev2, READING_AT));
	});

	test("a member reading live on revision 1 shows on the same words to a viewer on revision 2", async () => {
		const at = wordIn(rev1, READING_AT, 4);
		await reportLive(bob, buddyReadId, { position: at, mode: "scroll", dialWpm: null });
		try {
			const view = await liveChecks.memberView(alice, buddyReadId, new Date());
			const seen = snapshotFor(buddyReadId, { userId: alice, isLive: true, ...view });
			expect(seen.members.map((m) => [m.userId, m.wordPosition])).toEqual([
				[bob, wordIn(rev2, READING_AT, 4)],
			]);
		} finally {
			stopLive(bob, buddyReadId);
		}
	});

	test("a position and highlight pushed by an app still on revision 1 land on the same words", async () => {
		// An app released before revisions: it relays an ESP32 byte offset as a
		// revision-1 word. The device byte path itself is LESE-72.8's drill.
		const relayed = wordIn(rev1, RELAYED_AT, 1);
		const untied = {
			startWord: wordIn(rev1, "untied the boat"),
			startCharInWord: 0,
			endWord: wordIn(rev1, "untied the boat", 2),
			endCharInWord: 4,
		};
		await push(alice, {
			books: [book(rev1, { content: undefined, wordPosition: relayed, updatedAt: 3_000 })],
			highlights: [...aliceRev1Highlights(), highlight("h-relay", untied, rev1)].map((h) => ({
				...h,
				updatedAt: 3_000,
			})),
		});
		const row = await storedPosition();
		expect(row?.wordPosition).toBe(wordIn(rev2, RELAYED_AT, 1));
		expect(textOf(rev2, (await storedHighlight("h-relay")) as Span)).toBe("untied the boat");
		expect(textOf(rev2, (await storedHighlight("h-span")) as Span)).toBe(
			textOf(rev1, spanIn(rev1)),
		);
	});

	test("a second re-import carries every anchor through 1 -> 2 -> 3", async () => {
		const pulled = await pull(alice, {
			...REVS,
			"X-Sync-Have": BOOK,
			"X-Sync-Have-Revs": `${BOOK}@2`,
		});
		await push(
			alice,
			{
				books: [book(rev3, { contentRev: 3, revisionMap: map3, updatedAt: 400 })],
				highlights: movedByApp(
					pulled.highlights.filter((h) => h.bookId === BOOK && !h.deleted),
					map3,
				),
			},
			REVS,
		);
		const row = await storedPosition();
		expect(row?.contentRev).toBe(3);
		expect(row?.wordPosition).toBe(wordIn(rev3, RELAYED_AT, 1));
		expect(textOf(rev3, (await storedHighlight("h-span")) as Span)).toBe(
			textOf(rev1, spanIn(rev1)),
		);
		expect(textOf(rev3, (await storedHighlight("h-relay")) as Span)).toBe("untied the boat");
		expect(await storedSession()).toMatchObject({
			startWord: wordIn(rev3, SESSION.from),
			endWord: wordIn(rev3, SESSION.to, 2),
		});
		expect(textOf(rev3, await commentFor(alice))).toBe("green wax");
	});

	test("a copy holder catching up goes from revision 1 to 3, remapped by the server alone", async () => {
		// bob never pushes again: everything of his copy moves only by the server's catch-up.
		const data = await pull(bob, { ...REVS, "X-Sync-Have": bobBook });
		const copy = data.books.find((b) => b.bookId === bobBook);
		expect(copy).toMatchObject({
			contentRev: 3,
			content: rev3.content,
			wordPosition: wordIn(rev3, READING_AT),
		});
		expect(copy?.revisionMaps).toEqual([map2, map3]);
		const own = await storedHighlight("h-bob", bob);
		expect(own).toMatchObject({ anchorSnapped: false, deleted: false });
		expect(textOf(rev3, own as Span)).toBe(textOf(rev1, bobSpanIn(rev1)));
		expect(data.highlights.find((h) => h.highlightId === "h-bob")).toMatchObject(bobSpanIn(rev3));
		expect(await storedHighlight("h-bob-dropped", bob)).toMatchObject({
			startWord: wordIn(rev3, "cracked along"),
			startCharInWord: 2,
			endWord: wordIn(rev3, "one edge.", 1),
			endCharInWord: 0,
			anchorSnapped: true,
			deleted: false,
		});
		expect(textOf(rev3, await commentFor(bob))).toBe("green wax");
	});

	test("an Upgrade book onto tokenizer v2 carries the comment, the position and the copy, and a 2.2 client keeps its old text", async () => {
		const V2_APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions" };
		// The new importer recovers a paragraph whose symbols only tokenizer v2 counts as words.
		const rev4 = revisionOf(`The sum a + b = c was chalked by the door.\n\n${rev3.content}`, 2);
		expect(rev4.words.slice(0, 7)).toEqual(["The", "sum", "a", "+", "b", "=", "c"]);
		const aligned = alignTexts(
			{ text: rev3.content, tokenizerVersion: 1 },
			{ text: rev4.content, tokenizerVersion: 2 },
		);
		if (!aligned.ok) throw new Error(aligned.message);
		const map4 = { fromRev: 3, runs: aligned.runs };

		await push(
			alice,
			{
				books: [
					book(rev4, { contentRev: 4, tokenizerVersion: 2, revisionMap: map4, updatedAt: 300 }),
				],
			},
			V2_APP,
		);

		const row = await storedPosition();
		expect(row?.contentRev).toBe(4);
		expect(row?.wordPosition).toBe(wordIn(rev4, RELAYED_AT, 1));
		expect(textOf(rev4, await commentFor(alice))).toBe("green wax");
		expect(textOf(rev4, (await storedHighlight("h-span")) as Span)).toBe(
			textOf(rev1, spanIn(rev1)),
		);

		const copy = (await pull(bob, { ...V2_APP, "X-Sync-Have": bobBook })).books.find(
			(b) => b.bookId === bobBook,
		);
		expect(copy).toMatchObject({
			contentRev: 4,
			tokenizerVersion: 2,
			wordPosition: wordIn(rev4, READING_AT),
		});
		expect(textOf(rev4, await commentFor(bob))).toBe("green wax");

		const legacy = await pull(alice, { "X-Sync-Capabilities": "tokenizer:v2" });
		expect(legacy.withheldBookIds).toContain(BOOK);
	});
});
