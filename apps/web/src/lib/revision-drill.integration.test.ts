// @vitest-environment node
//
// The revision drill (LESE-80.3): a book is re-imported with a changed importer
// as a new revision, and every anchor is checked against the words themselves,
// not against hand-computed positions. Skipped when DATABASE_URL is unset;
// point it at a throwaway database.
import { randomUUID } from "node:crypto";
import { extractParagraphs } from "@lesefluss/book-import/utils/dom-paragraphs";
import {
	type EqualRun,
	type SyncBook,
	type SyncHighlight,
	type SyncPayload,
	translatorBetweenRevisions,
	WordIndex,
	wordPos,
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
import { createBuddyRead, respondToBuddyReadInvite } from "~/lib/social/buddy-reads";
import { createFriendship } from "~/lib/social/friends";
import { claimHandle } from "~/lib/social/handle";
import { listInbox } from "~/lib/social/inbox";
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
 * The changed importer: puts a space at `<br>`, keeps asides, figure captions
 * and table rows, and drops page-number paragraphs.
 */
function importWithChangedImporter(html: string): string {
	const body = parseBody(html);
	const doc = body.ownerDocument;
	for (const br of Array.from(body.querySelectorAll("p br")))
		br.replaceWith(doc.createTextNode(" "));
	for (const p of Array.from(body.querySelectorAll("p.pagenum"))) p.remove();
	for (const aside of Array.from(body.querySelectorAll("aside"))) retag(aside, "div");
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

/** Equal runs of a longest common subsequence of the two word lists. */
function alignWords(oldWords: readonly string[], newWords: readonly string[]): EqualRun[] {
	const n = oldWords.length;
	const m = newWords.length;
	const lcs = new Int32Array((n + 1) * (m + 1));
	const at = (i: number, j: number) => i * (m + 1) + j;
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			lcs[at(i, j)] =
				oldWords[i] === newWords[j]
					? (lcs[at(i + 1, j + 1)] as number) + 1
					: Math.max(lcs[at(i + 1, j)] as number, lcs[at(i, j + 1)] as number);
		}
	}
	const runs: EqualRun[] = [];
	let i = 0;
	let j = 0;
	while (i < n && j < m) {
		if (oldWords[i] === newWords[j]) {
			const last = runs[runs.length - 1];
			if (last && last.from + last.length === i && last.to + last.length === j) last.length++;
			else runs.push({ from: i, to: j, length: 1 });
			i++;
			j++;
		} else if ((lcs[at(i + 1, j)] as number) >= (lcs[at(i, j + 1)] as number)) {
			i++;
		} else {
			j++;
		}
	}
	return runs;
}

type Revision = { content: string; index: WordIndex; words: string[] };

function revisionOf(content: string): Revision {
	const index = WordIndex.build(content);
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

describe.skipIf(!hasDb)("revision drill: a re-import with a changed importer", () => {
	const run = randomUUID().slice(0, 8);
	const alice = `test-drill-a-${run}`;
	const bob = `test-drill-b-${run}`;
	const all = [alice, bob];
	const BOOK = randomUUID().replace(/-/g, "").slice(0, 8);

	const rev1 = revisionOf(importWithCurrentImporter(SOURCE_HTML));
	const rev2 = revisionOf(importWithChangedImporter(SOURCE_HTML));
	const map = { fromRev: 1, runs: alignWords(rev1.words, rev2.words) };
	const translator = translatorBetweenRevisions(new Map([[2, map.runs]]), 1, 2);
	if (!translator) throw new Error("the drill's map is missing");
	const toRev2 = translator;

	const READING_AT = "drifted out into the fog";
	const SPAN = { from: "lantern post leaned", to: "toward the water." };
	const COMMENT_ON = "sealed with green wax,";
	const SESSION = { from: "Mara walked", to: "her own name." };

	const spanIn = (rev: Revision): Span => ({
		startWord: wordIn(rev, SPAN.from),
		startCharInWord: 2,
		endWord: wordIn(rev, SPAN.to, 2),
		endCharInWord: 5,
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

	function highlight(id: string, span: Span, rev: Revision): SyncHighlight {
		return {
			highlightId: id,
			bookId: BOOK,
			...span,
			color: "yellow",
			note: null,
			text: textOf(rev, span),
			deleted: false,
			createdAt: 1_000,
			updatedAt: 1_000,
		};
	}

	const rev1Highlights = () => [
		highlight("h-span", spanIn(rev1), rev1),
		highlight(
			"h-pagenum",
			{
				startWord: wordIn(rev1, "13"),
				startCharInWord: 0,
				endWord: wordIn(rev1, "13"),
				endCharInWord: 2,
			},
			rev1,
		),
	];

	async function storedPosition() {
		const [row] = await db
			.select({ wordPosition: syncBooks.wordPosition, contentRev: syncBooks.contentRev })
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, alice), eq(syncBooks.bookId, BOOK)));
		return row;
	}

	async function storedHighlight(id: string) {
		const [row] = await db
			.select()
			.from(syncHighlights)
			.where(and(eq(syncHighlights.userId, alice), eq(syncHighlights.highlightId, id)));
		return row;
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
				highlights: rev1Highlights(),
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
		await db
			.update(syncBooks)
			.set({ wordPosition: wordIn(rev1, READING_AT) })
			.where(and(eq(syncBooks.userId, bob), eq(syncBooks.bookId, bobBook)));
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

		// The re-import. The book entry is older than the stored position, so only
		// the server's remap can move that; highlights travel in full, and the
		// re-importing client holds the map, so it sends its own in revision 2.
		await push(
			alice,
			{
				books: [book(rev2, { contentRev: 2, revisionMap: map, updatedAt: 500 })],
				highlights: rev1Highlights().map((h) => {
					const start = toRev2(h.startWord);
					const end = toRev2(h.endWord);
					return {
						...h,
						startWord: start.position,
						startCharInWord: start.exact ? h.startCharInWord : 0,
						endWord: end.position,
						endCharInWord: end.exact ? h.endCharInWord : 0,
					};
				}),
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

	test("the changed importer renumbers the words", () => {
		expect(rev1.words).toContain("right,and");
		expect(rev2.words).not.toContain("right,and");
		expect(rev1.words).not.toContain("log");
		expect(rev2.words).toContain("log");
		expect(rev2.words).not.toContain("13");
		expect(wordIn(rev2, READING_AT)).not.toBe(wordIn(rev1, READING_AT));
		expect(wordIn(rev2, COMMENT_ON)).not.toBe(wordIn(rev1, COMMENT_ON));
	});

	test("the reading position lands on the same word", async () => {
		const row = await storedPosition();
		expect(row?.contentRev).toBe(2);
		expect(row?.wordPosition).toBe(wordIn(rev2, READING_AT, 4));
		expect(wordsAt(rev2, (row?.wordPosition ?? 0) - 4, 5)).toBe(READING_AT);
	});

	test("a highlight covers the same text", async () => {
		const row = await storedHighlight("h-span");
		expect(row).toMatchObject({ ...spanIn(rev2), anchorSnapped: false });
		expect(textOf(rev2, row as Span)).toBe(textOf(rev1, spanIn(rev1)));
	});

	test("a reading session spans the same words", async () => {
		const [s] = await db
			.select()
			.from(syncReadingSessions)
			.where(eq(syncReadingSessions.userId, alice));
		expect(s).toMatchObject({
			startWord: wordIn(rev2, SESSION.from),
			endWord: wordIn(rev2, SESSION.to, 2),
		});
	});

	test("anchors on text the changed importer split or dropped snap to a neighbour and are flagged", async () => {
		const [b] = await db.select().from(syncBookmarks).where(eq(syncBookmarks.userId, alice));
		expect(b?.anchorSnapped).toBe(true);
		// Both are ties between two neighbours; a tie goes forward.
		expect(b?.word).toBe(wordIn(rev2, "the letter was not"));

		const pagenum = await storedHighlight("h-pagenum");
		expect(pagenum?.anchorSnapped).toBe(true);
		expect(pagenum?.startWord).toBe(wordIn(rev2, "Mara read"));
	});

	test("a buddy comment made on revision 1 sits on the same words for the host on revision 2", async () => {
		const forAlice = await getDiscussion(alice, buddyReadId);
		const comment = forAlice.items.find((i) => i.kind === "comment");
		expect(comment).toMatchObject({
			startWord: wordIn(rev2, COMMENT_ON, 2),
			endWord: wordIn(rev2, COMMENT_ON, 3),
		});
		expect(textOf(rev2, comment as Span)).toBe("green wax");

		const forBob = await getDiscussion(bob, buddyReadId);
		const own = forBob.items.find((i) => i.kind === "comment");
		expect(textOf(rev1, own as Span)).toBe("green wax");
	});

	test("the ESP32 position relayed by an app on revision 1 lands on the same word", async () => {
		// The device holds a byte offset into revision 1, inside "ferryman" of the last paragraph.
		const ferryman = wordIn(rev1, "The ferryman untied", 1);
		const deviceByte = rev1.index.byteOf(wordPos(ferryman)) + 3;
		const relayed = rev1.index.wordOf(deviceByte);
		expect(relayed).toBe(ferryman);

		// An app without book revisions pushes its whole state in revision 1.
		await push(alice, {
			books: [book(rev1, { content: undefined, wordPosition: relayed, updatedAt: 3_000 })],
			highlights: rev1Highlights(),
		});
		const row = await storedPosition();
		expect(row?.wordPosition).toBe(wordIn(rev2, "The ferryman untied", 1));
		expect(textOf(rev2, (await storedHighlight("h-span")) as Span)).toBe(
			textOf(rev1, spanIn(rev1)),
		);
	});
});
