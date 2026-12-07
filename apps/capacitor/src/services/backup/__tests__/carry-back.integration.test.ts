// @vitest-environment node
//
// LESE-134.11: the dogfood week on a staging copy, carried back to production.
// A phone's dev build reads a week against staging while a tablet goes on with
// production; on day one the dev build's backup is restored into the release
// app on production. The app's own sync, backup and restore run against the
// real web sync handlers, with one account per server on a throwaway Postgres.
// `pnpm --dir apps/capacitor test:integration`; skipped without DATABASE_URL.
import { randomUUID } from "node:crypto";
import {
	alignTexts,
	revisionContentHash,
	type SyncResponse,
	streakFromDays,
	utf8ByteLength,
	WordIndex,
	wordPos,
} from "@lesefluss/core";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { db as serverDb } from "~/db";
import { user } from "~/db/auth-schema";
import { Route as SyncRoute } from "~/routes/api/sync";
import { createTestDb } from "../../db/__tests__/test-db";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

type Device = {
	library: ReturnType<typeof createTestDb>;
	prefs: Map<string, string>;
	account: string;
	signedIn: boolean;
};
const on = vi.hoisted(() => ({ device: null as unknown as Device }));

vi.mock("../../db/index", () => ({
	get db() {
		return on.device.library.db;
	},
	writeTransaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(on.device.library.db),
}));
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: on.device.prefs.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			on.device.prefs.set(key, value);
		},
		remove: async ({ key }: { key: string }) => {
			on.device.prefs.delete(key);
		},
	},
}));
vi.mock("../../../test-hooks/sync", () => ({ exposeRemoteSettingsApply: () => {} }));
vi.mock("../../sync/auth-client", () => ({
	SYNC_URL: "https://lesefluss.test",
	syncAuthClient: null,
}));
vi.mock("../../sync/session", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../sync/session")>()),
	isSyncReady: async () => on.device.signedIn,
	hasAdoptedServerSettings: async () => true,
}));
vi.mock("../../telemetry", () => ({ reportEvent: () => {}, errorMessage: String }));
vi.mock("../../book-import/commit", () => ({
	saveOriginalFile: async (id: string) => `books/${id}`,
}));

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const syncHandlers = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

/** Requests reach the sync handlers as the account of the device that sends them. */
vi.mock("../../authed-fetch", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../authed-fetch")>();
	return {
		...actual,
		authedFetch: async (
			path: string,
			options?: RequestInit & { headers?: Record<string, string> },
		) => {
			const url = new URL(path, "https://lesefluss.test");
			const method = options?.method ?? "GET";
			const handler = url.pathname === "/api/sync" ? syncHandlers[method] : undefined;
			if (!handler) throw new Error(`no route in this test: ${method} ${path}`);
			const res = await handler({
				request: new Request(url, {
					method,
					headers: { "Content-Type": "application/json", ...options?.headers },
					body: options?.body,
				}),
				context: { user: { id: on.device.account } },
			});
			if (!res.ok) throw new actual.AuthedFetchError(res.status, await res.text(), null);
			return res;
		},
	};
});

const hasDb = Boolean(process.env.DATABASE_URL);

const B1 = "ca0b0001"; // read all week on the phone
const B2 = "ca0b0002"; // added on the phone, production never had it
const B3 = "ca0b0003"; // read further on the tablet
const B4 = "ca0b0004"; // deleted on the tablet
const B5 = "ca0b0005"; // revised on the tablet
const WORDS = Array.from({ length: 400 }, (_, i) => `w${i}`).join(" ");
const OLD = "One two three four five six seven eight nine ten.";
const NEW = "One two three five six seven new words eight nine ten.";

/** Noon `daysAgo` days back: a sitting no late-night rule moves to another day. */
function noon(daysAgo: number): number {
	const d = new Date();
	d.setDate(d.getDate() - daysAgo);
	d.setHours(12, 0, 0, 0);
	return d.getTime();
}

/**
 * The runbook's order restores into a fresh install signed out, then signs in.
 * Restoring into the release app signed in, which already took production's
 * newer revision of a book the backup holds older, must land the same.
 */
const ORDERS = [
	{ order: "restored signed out into a fresh install, then signed in", signedIn: false },
	{ order: "restored into the signed-in release app after its pull", signedIn: true },
];

describe.skipIf(!hasDb).each(ORDERS)(
	"carrying a dogfood week on staging back to production, $order (integration)",
	({ signedIn: restoreSignedIn }) => {
		const tag = randomUUID().slice(0, 8);
		const PROD = `test-prod-${tag}`;
		const STAGING = `test-staging-${tag}`;
		const devices: Device[] = [];

		type App = Awaited<ReturnType<typeof loadApp>>;

		/** One installed app: its own library, preferences and module state. */
		async function loadApp(account: string, signedIn = true) {
			const device: Device = { library: createTestDb(), prefs: new Map(), account, signedIn };
			devices.push(device);
			on.device = device;
			vi.resetModules();
			const sync = await import("../../sync/index");
			const books = await import("../../db/queries/books");
			const { queries } = await import("../../db/queries");
			const highlights = await import("../../db/queries/highlights");
			const bookmarks = await import("../../db/queries/bookmarks");
			const { reviseBook } = await import("../../book-upgrade/revise");
			const { writeBackup } = await import("../write-backup");
			const { BackupArchive, inThreadChannel } = await import("../archive-client");
			const restore = await import("../restore");
			const { readDaysOf } = await import("../../stats/aggregate");
			sync._setPullRetryDelaysForTests([]);
			const use = <T>(fn: () => Promise<T>): Promise<T> => {
				on.device = device;
				return fn();
			};
			return {
				device,
				use,
				sync: () => use(() => sync.fullSync({ reportNotBackedUp: false })),
				sql: (statement: string) => device.library.raw.exec(statement),
				row: (query: string, ...params: (string | number)[]) =>
					device.library.raw.prepare(query).get(...params) as Record<string, unknown> | undefined,
				books,
				queries,
				highlights,
				bookmarks,
				reviseBook,
				readDaysOf,
				async backup(): Promise<File> {
					return use(async () => {
						const out: { file?: Blob } = {};
						const archive = new BackupArchive(inThreadChannel(), {
							format: "file",
							append: async () => {},
							close: async (file) => {
								out.file = file;
							},
						});
						await archive.open("b.zip", new Date());
						await writeBackup(archive, { appVersion: "3.0.0-dev", now: new Date() });
						await archive.finish();
						if (!out.file) throw new Error("archive wrote no file");
						return new File([out.file], "lesefluss-backup.zip");
					});
				},
				async restore(file: File) {
					return use(async () => {
						restore.resetRestore();
						await restore.openBackupFile(file);
						await restore.runRestore();
						const done = restore.getRestoreJob();
						if (done.status !== "done") throw new Error(`restore ended ${JSON.stringify(done)}`);
						return done.summary;
					});
				},
			};
		}

		async function addBook(app: App, id: string, content: string) {
			await app.use(() =>
				app.books.addBookWithContent(
					{
						id,
						title: `Book ${id}`,
						fileFormat: "txt",
						size: utf8ByteLength(content),
						wordCount: WordIndex.build(content).wordCount,
						isActive: false,
						addedAt: noon(30),
						updatedAt: noon(30),
						metadataUpdatedAt: noon(30),
					},
					content,
					null,
					null,
					null,
					null,
				),
			);
		}

		async function read(app: App, id: string, word: number) {
			await app.use(async () => {
				const book = await app.books.getBook(id);
				if (!book) throw new Error(`no book ${id}`);
				const { isWritten } = await app.books.writeReaderPosition(id, {
					wordPosition: wordPos(word),
					lastRead: Date.now(),
					baseRev: book.updatedAt,
					contentRev: book.contentRev,
				});
				expect(isWritten).toBe(true);
			});
		}

		function sitting(app: App, id: string, bookId: string, daysAgo: number, endWord: number) {
			const at = noon(daysAgo);
			app.sql(`INSERT INTO reading_sessions (id, book_id, mode, started_at, ended_at, duration_ms, words_read, start_word, end_word, updated_at)
			VALUES ('${id}', '${bookId}', 'scroll', ${at}, ${at + 1_200_000}, 1200000, 300, 0, ${endWord}, ${at + 1_200_000})`);
		}

		async function mark(
			app: App,
			id: string,
			bookId: string,
			from: number,
			to: number,
			text: string,
		) {
			await app.use(() =>
				app.highlights.addHighlight({
					id,
					bookId,
					startWord: wordPos(from),
					startCharInWord: 0,
					endWord: wordPos(to),
					endCharInWord: text.split(" ").at(-1)?.length ?? 0,
					color: "yellow",
					note: null,
					text,
					createdAt: Date.now(),
					updatedAt: Date.now(),
				}),
			);
		}

		/** Each account table with the column that names its account: `user_id`, else `origin_user_id`. */
		async function accountTables() {
			const rows = await serverDb.execute<{ table_name: string; column_name: string }>(sql`
			SELECT table_name, column_name FROM information_schema.columns
			WHERE table_schema = 'public' AND column_name IN ('user_id', 'origin_user_id')
				AND table_name LIKE 'sync_%'
			ORDER BY column_name DESC`);
			const tables = new Map<string, { column: string; alsoOrigin: boolean }>();
			for (const { table_name: table, column_name: column } of rows.rows) {
				const seen = tables.get(table);
				if (seen) seen.alsoOrigin = true;
				else tables.set(table, { column, alsoOrigin: false });
			}
			return tables;
		}

		/** Staging is a copy of production taken at the start of the week, as pg_dump makes it. */
		async function copyProductionToStaging() {
			for (const [table, { column, alsoOrigin }] of await accountTables()) {
				const columns = await serverDb.execute<{ column_name: string }>(sql`
				SELECT column_name FROM information_schema.columns
				WHERE table_schema = 'public' AND table_name = ${table} AND is_generated = 'NEVER'`);
				const list = sql.join(
					columns.rows.map((c) => sql.identifier(c.column_name)),
					sql`, `,
				);
				const t = sql.identifier(table);
				const c = sql.identifier(column);
				await serverDb.execute(
					sql`CREATE TEMP TABLE carry_copy AS SELECT * FROM ${t} WHERE ${c} = ${PROD}`,
				);
				await serverDb.execute(sql`UPDATE carry_copy SET ${c} = ${STAGING}`);
				if (alsoOrigin) {
					await serverDb.execute(
						sql`UPDATE carry_copy SET origin_user_id = ${STAGING} WHERE origin_user_id = ${PROD}`,
					);
				}
				await serverDb.execute(sql`INSERT INTO ${t} (${list}) SELECT ${list} FROM carry_copy`);
				await serverDb.execute(sql`DROP TABLE carry_copy`);
			}
		}

		async function wipe() {
			for (const [table, { column }] of await accountTables()) {
				await serverDb.execute(
					sql`DELETE FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} IN (${PROD}, ${STAGING})`,
				);
			}
		}

		async function production(): Promise<SyncResponse> {
			const res = await syncHandlers.GET({
				request: new Request("https://lesefluss.test/api/sync?sessionTombstonesSince=0", {
					headers: { "X-Sync-Capabilities": "tokenizer:v2,book-revisions,book-format:v1" },
				}),
				context: { user: { id: PROD } },
			});
			expect(res.ok).toBe(true);
			return (await res.json()) as SyncResponse;
		}

		let phone: App;
		let release: App;
		let tablet: App;
		let carry: App;
		let backup: File;

		beforeAll(async () => {
			vi.stubEnv("ORIGIN_KEY_SECRET", "test");
			for (const id of [PROD, STAGING]) {
				await serverDb.insert(user).values({ id, name: "Carry", email: `${id}@example.test` });
			}

			// Before the week: the release app on production.
			release = await loadApp(PROD);
			for (const id of [B1, B3, B4]) await addBook(release, id, WORDS);
			await addBook(release, B5, OLD);
			await read(release, B1, 20);
			sitting(release, "s-before", B1, 8, 20);
			await release.sync();
			await copyProductionToStaging();

			// The week: the dev build on staging, the tablet on production.
			phone = await loadApp(STAGING);
			await phone.sync();
			tablet = await loadApp(PROD);
			await tablet.sync();

			for (let day = 7; day >= 1; day--) {
				sitting(phone, `s-week-${day}`, B1, day, 20 + (8 - day) * 30);
			}
			await read(phone, B1, 230);
			phone.sql(`INSERT INTO reading_goals (id, book_id, mode, status, started_at, start_word, plan_start_date, plan_start_word, target_date, daily_percent, carried_days_met, created_at, updated_at)
			VALUES ('g-week', '${B1}', 'pace', 'active', ${noon(7)}, 20, '2026-01-01', 20, '2027-01-01', 5, 7, ${noon(7)}, ${noon(1)})`);
			await mark(phone, "h-week", B1, 100, 101, "w100 w101");
			await phone.use(() => phone.bookmarks.addBookmark({ bookId: B1, word: wordPos(150) }));
			await addBook(phone, B2, WORDS);
			await mark(phone, "h-new-book", B2, 5, 6, "w5 w6");
			await read(phone, B3, 50);
			await read(phone, B4, 30);
			await mark(phone, "h-deleted-book", B4, 10, 11, "w10 w11");
			await read(phone, B5, 8);
			await mark(phone, "h-across", B5, 7, 8, "eight nine");
			await phone.sync();

			await read(tablet, B3, 300);
			await tablet.use(() => tablet.books.deleteBook(B4));
			await tablet.use(async () => {
				const aligned = alignTexts({ text: OLD }, { text: NEW });
				if (!aligned.ok) throw new Error(aligned.message);
				const outcome = await tablet.reviseBook({
					bookId: B5,
					fromRev: 1,
					content: NEW,
					markup: null,
					chapters: null,
					linkRanges: null,
					tokenizerVersion: 1,
					wordCount: WordIndex.build(NEW).wordCount,
					size: utf8ByteLength(NEW),
					contentHash: revisionContentHash(NEW, 1),
					runs: aligned.runs,
					keepsText: false,
					importerVersion: 2,
				});
				expect(outcome).toEqual({ ok: true });
			});
			await tablet.sync();

			backup = await phone.backup();
			if (restoreSignedIn) {
				carry = release;
				await carry.sync();
				expect(carry.row("SELECT content_rev FROM books WHERE id = ?", B5)).toEqual({
					content_rev: 2,
				});
				await carry.restore(backup);
			} else {
				carry = await loadApp(PROD, false);
				await carry.restore(backup);
				carry.device.signedIn = true;
			}
			await carry.sync();
		});

		afterAll(async () => {
			vi.unstubAllEnvs();
			if (!hasDb) return;
			await wipe();
			for (const id of [PROD, STAGING]) await serverDb.delete(user).where(sql`id = ${id}`);
			for (const d of devices) d.library.close();
		});

		it("brings the week's sittings and goal progress to production once, and the streak counts through the week", async () => {
			const prod = await production();
			const sittings = prod.readingSessions.map((s) => s.sessionId).sort();
			expect(sittings).toEqual([
				"s-before",
				...Array.from({ length: 7 }, (_, i) => `s-week-${i + 1}`),
			]);
			expect(new Set(prod.readingSessions.map((s) => s.startedAt)).size).toBe(8);
			expect(prod.readingGoals).toEqual([
				expect.objectContaining({ goalId: "g-week", carriedDaysMet: 7, deleted: false }),
			]);

			const days = carry.readDaysOf(prod.readingSessions);
			const today = new Date();
			const key = (d: Date) =>
				`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
			expect(streakFromDays(days, key(today), key(today)).current).toBe(8);

			const fresh = await loadApp(PROD);
			await fresh.sync();
			expect((await fresh.use(() => fresh.queries.getStreak())).current).toBe(8);
		});

		it("keeps production's further position, newer revision and deletion", async () => {
			const prod = await production();
			const byId = new Map(prod.books.map((b) => [b.bookId, b]));
			expect(byId.get(B1)).toMatchObject({ wordPosition: 230, deleted: false });
			expect(byId.get(B3)).toMatchObject({ wordPosition: 300, deleted: false });
			expect(byId.get(B4)).toMatchObject({ deleted: true });
			expect(byId.get(B5)).toMatchObject({ contentRev: 2, wordPosition: 9, deleted: false });
			expect(prod.highlights.filter((h) => h.bookId === B4 && !h.deleted)).toEqual([]);

			expect(carry.row("SELECT id FROM books WHERE id = ? AND deleted = 0", B4)).toBeUndefined();
			expect(carry.row("SELECT content_rev, word_position FROM books WHERE id = ?", B5)).toEqual({
				content_rev: 2,
				// "nine", word 8 of the text the phone read, is word 9 of the revision.
				word_position: 9,
			});
			expect(carry.row("SELECT word_position FROM books WHERE id = ?", B3)).toEqual({
				word_position: 300,
			});
		});

		it("brings highlights, bookmarks and books production lacked once, anchored to the words, across a revision too", async () => {
			const once = async () => {
				const prod = await production();
				const live = prod.highlights.filter((h) => !h.deleted);
				expect(live.map((h) => h.highlightId).sort()).toEqual(["h-across", "h-new-book", "h-week"]);
				expect(live.find((h) => h.highlightId === "h-across")).toMatchObject({
					bookId: B5,
					startWord: 8,
					endWord: 9,
					text: "eight nine",
				});
				expect(live.find((h) => h.highlightId === "h-week")).toMatchObject({ startWord: 100 });
				expect(prod.bookmarks?.filter((m) => !m.deleted)).toEqual([
					expect.objectContaining({ bookId: B1, word: 150 }),
				]);
				expect(prod.books.filter((b) => b.bookId === B2)).toEqual([
					expect.objectContaining({ deleted: false, contentRev: 1 }),
				]);
				expect(prod.contentBookIds).toContain(B2);
			};
			await once();

			await carry.restore(backup);
			await carry.sync();
			await once();
			expect((await production()).readingSessions).toHaveLength(8);
		});
	},
);
