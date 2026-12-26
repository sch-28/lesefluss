// @vitest-environment node
//
// A list shared before its storage books' file hashes were read, against a real Postgres database.
// Skipped when DATABASE_URL is unset.
import { randomUUID } from "node:crypto";
import { collectionShareMatcher, type SyncBook, type SyncPayload } from "@lesefluss/core";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { socialCollectionShare, socialHandle, socialShareConsent, syncBooks } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";
import {
	readCollectionShare,
	respondToCollectionShare,
	shareCollection,
} from "./collection-shares";
import { createFriendship } from "./friends";
import { claimHandle } from "./handle";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);
const SHA = "c".repeat(64);
const APP = { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1,page-books:v1" };

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

describe.skipIf(!hasDb)("a list shared before its books were hashed (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const sender = `test-cwait-a-${run}`;
	const friend = `test-cwait-b-${run}`;
	const now = new Date();
	const bookId = run;

	async function pushBook(book: Partial<SyncBook>) {
		const payload = {
			books: [
				{
					bookId,
					title: "Issue 1",
					author: null,
					fileSize: 0,
					wordCount: 200_000,
					wordPosition: 0,
					content: "",
					deleted: false,
					positionUnit: "page",
					originalFormat: "cbz",
					updatedAt: 1_000,
					...book,
				},
			],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		} as unknown as SyncPayload;
		const res = await syncHandlers.POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json", ...APP },
				body: JSON.stringify(payload),
			}),
			context: { user: { id: sender } },
		});
		expect(res.ok).toBe(true);
	}

	beforeAll(async () => {
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		process.env.BETTER_AUTH_SECRET ??= "test-secret";
		process.env.BETTER_AUTH_URL ??= "https://lesefluss.test";
		await db
			.insert(user)
			.values(
				[sender, friend].map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })),
			);
		await claimHandle(sender, `wa_${run}`, "wa");
		await claimHandle(friend, `wb_${run}`, "wb");
		await db.transaction((tx) => createFriendship(tx, sender, friend, now));
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await db.delete(syncBooks).where(eq(syncBooks.userId, sender));
		await db.delete(socialShareConsent).where(eq(socialShareConsent.userId, sender));
		await db.delete(socialHandle).where(inArray(socialHandle.userId, [sender, friend]));
		await db.delete(user).where(inArray(user.id, [sender, friend]));
	});

	test("a place sent without a hash is keyed once its book's hash syncs through the sync route, in the list and the applied copy", async () => {
		const { shareId, version } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col-${run}`,
			name: "Runaways",
			entries: [
				{ title: "Issue 1", number: 1, bookId },
				{ title: "Issue 2", number: 2 },
			],
			confirmRights: true,
		});
		await respondToCollectionShare(friend, {
			shareId,
			action: "accept",
			version,
			copyCollectionId: `copy-${run}`,
		});
		const before = await readCollectionShare(friend, shareId);
		expect(before.entries.map((e) => e.matchKey)).toEqual([null, null]);
		expect(JSON.stringify(before)).not.toContain(bookId);

		// Not hashed yet: nothing to key.
		await pushBook({ sourceSha256: null });
		expect((await readCollectionShare(friend, shareId)).entries[0]?.matchKey).toBeNull();

		const shareRow = async () =>
			(
				await db.select().from(socialCollectionShare).where(eq(socialCollectionShare.id, shareId))
			)[0];
		const updatedBefore = (await shareRow())?.updatedAt.getTime();
		await pushBook({ sourceSha256: SHA, updatedAt: 2_000 });

		const after = await readCollectionShare(friend, shareId);
		const digest = await collectionShareMatcher(after.key);
		expect(after.version).toBe(version);
		expect(after.entries.map((e) => e.matchKey)).toEqual([await digest(SHA), null]);
		const row = await shareRow();
		expect(row?.appliedList?.entries[0]?.matchKey).toBe(await digest(SHA));
		expect(JSON.stringify(row?.entries)).not.toContain("waitingBookId");
		// A keyed place is no share the sender sent: her daily limit counts by updatedAt.
		expect(row?.updatedAt.getTime()).toBe(updatedBefore);
	});

	test("a share withdrawn while its place is being keyed stays withdrawn", async () => {
		const otherBook = randomUUID().slice(0, 8);
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col2-${run}`,
			name: "Saga",
			entries: [{ title: "Saga 1", number: 1, bookId: otherBook }],
			confirmRights: true,
		});
		await pushBook({ bookId: otherBook, sourceSha256: null });

		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let locked = () => {};
		const isLocked = new Promise<void>((resolve) => {
			locked = resolve;
		});
		const withdrawing = db.transaction(async (tx) => {
			await tx
				.update(socialCollectionShare)
				.set({ status: "revoked", entries: null })
				.where(eq(socialCollectionShare.id, shareId));
			locked();
			await held;
		});
		await isLocked;
		const pushing = pushBook({ bookId: otherBook, sourceSha256: SHA, updatedAt: 2_000 });
		await vi.waitFor(async () => {
			const waiters = await db.execute(
				sql`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
			);
			expect(waiters.rows.length).toBeGreaterThan(0);
		});
		release();
		await withdrawing;
		await pushing;

		const [row] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		expect(row?.status).toBe("revoked");
		expect(row?.entries).toBeNull();
	});

	test("a place whose book's hash is on the server already is keyed when the list is shared (LESE-420)", async () => {
		const hashedBook = randomUUID().slice(0, 8);
		await pushBook({ bookId: hashedBook, sourceSha256: SHA });
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col3-${run}`,
			name: "Paper Girls",
			entries: [{ title: "Paper Girls 1", number: 1, bookId: hashedBook }],
			confirmRights: true,
		});
		const read = await readCollectionShare(friend, shareId);
		const digest = await collectionShareMatcher(read.key);
		expect(read.entries[0]?.matchKey).toBe(await digest(SHA));
		const [row] = await db
			.select()
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		expect(JSON.stringify(row?.entries)).not.toContain("waitingBookId");
	});

	test("a push of positions, or of books hashed already, waits on no share row (LESE-420)", async () => {
		const hashedBook = randomUUID().slice(0, 8);
		const waitingBook = randomUUID().slice(0, 8);
		const freshBook = randomUUID().slice(0, 8);
		await pushBook({ bookId: hashedBook, sourceSha256: SHA });
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col4-${run}`,
			name: "Monstress",
			entries: [{ title: "Monstress 1", number: 1, bookId: waitingBook }],
			confirmRights: true,
		});

		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let locked = () => {};
		const isLocked = new Promise<void>((resolve) => {
			locked = resolve;
		});
		const holding = db.transaction(async (tx) => {
			await tx.execute(
				sql`select 1 from ${socialCollectionShare} where ${socialCollectionShare.id} = ${shareId} for update`,
			);
			locked();
			await held;
		});
		await isLocked;
		const inTime = (p: Promise<void>) =>
			Promise.race([
				p.then(() => "done"),
				new Promise((resolve) => setTimeout(() => resolve("waited"), 3_000)),
			]);
		try {
			expect(
				await inTime(
					pushBook({ bookId: hashedBook, sourceSha256: SHA, wordPosition: 40, updatedAt: 3_000 }),
				),
			).toBe("done");
			expect(
				await inTime(
					pushBook({ bookId: waitingBook, sourceSha256: null, wordPosition: 7, updatedAt: 3_000 }),
				),
			).toBe("done");
			// Newly hashed, but no share waits on it.
			expect(
				await inTime(pushBook({ bookId: freshBook, sourceSha256: SHA, updatedAt: 3_000 })),
			).toBe("done");
		} finally {
			release();
			await holding;
		}
	});

	test("a place whose book is deleted stops waiting (LESE-420)", async () => {
		const goneBook = randomUUID().slice(0, 8);
		await pushBook({ bookId: goneBook, sourceSha256: null });
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col5-${run}`,
			name: "East of West",
			entries: [{ title: "East of West 1", number: 1, bookId: goneBook }],
			confirmRights: true,
		});
		const entriesOf = async () =>
			(
				await db
					.select({ entries: socialCollectionShare.entries })
					.from(socialCollectionShare)
					.where(eq(socialCollectionShare.id, shareId))
			)[0]?.entries;
		expect(JSON.stringify(await entriesOf())).toContain(goneBook);
		await pushBook({ bookId: goneBook, sourceSha256: null, deleted: true, updatedAt: 4_000 });
		const entries = await entriesOf();
		expect(JSON.stringify(entries)).not.toContain("waitingBookId");
		expect(entries?.[0]?.matchKey).toBeNull();
	});
	test("a place a keying missed is keyed by its book's next push (LESE-420)", async () => {
		const missedBook = randomUUID().slice(0, 8);
		await pushBook({ bookId: missedBook, sourceSha256: null });
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col6-${run}`,
			name: "Paper Girls",
			entries: [{ title: "Paper Girls 1", number: 1, bookId: missedBook }],
			confirmRights: true,
		});
		// The hash landed while its keying failed: only the server's book row has it.
		await db.update(syncBooks).set({ sourceSha256: SHA }).where(eq(syncBooks.bookId, missedBook));
		await pushBook({ bookId: missedBook, sourceSha256: SHA, wordPosition: 9, updatedAt: 5_000 });
		const [row] = await db
			.select({ entries: socialCollectionShare.entries, matchKey: socialCollectionShare.matchKey })
			.from(socialCollectionShare)
			.where(eq(socialCollectionShare.id, shareId));
		const digest = await collectionShareMatcher(row?.matchKey ?? "");
		expect(row?.entries?.[0]?.matchKey).toBe(await digest(SHA));
		expect(JSON.stringify(row?.entries)).not.toContain("waitingBookId");
	});

	test("a push that keys a place has committed its books before it waits on the share row (LESE-420)", async () => {
		const lateBook = randomUUID().slice(0, 8);
		await pushBook({ bookId: lateBook, sourceSha256: null });
		const { shareId } = await shareCollection(sender, {
			recipientId: friend,
			collectionId: `col7-${run}`,
			name: "Saga",
			entries: [{ title: "Saga 1", number: 1, bookId: lateBook }],
			confirmRights: true,
		});
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		let locked = () => {};
		const isLocked = new Promise<void>((resolve) => {
			locked = resolve;
		});
		const holding = db.transaction(async (tx) => {
			await tx.execute(
				sql`select 1 from ${socialCollectionShare} where ${socialCollectionShare.id} = ${shareId} for update`,
			);
			locked();
			await held;
		});
		await isLocked;
		let pushed = false;
		const push = pushBook({ bookId: lateBook, sourceSha256: SHA, updatedAt: 6_000 }).then(() => {
			pushed = true;
		});
		try {
			let committed: string | null | undefined = null;
			for (let i = 0; i < 60 && !committed; i++) {
				await new Promise((resolve) => setTimeout(resolve, 50));
				committed = (
					await db
						.select({ sha: syncBooks.sourceSha256 })
						.from(syncBooks)
						.where(eq(syncBooks.bookId, lateBook))
				)[0]?.sha;
			}
			expect(committed).toBe(SHA);
			expect(pushed).toBe(false);
		} finally {
			release();
			await holding;
			await push;
		}
	});
});
