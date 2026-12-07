// @vitest-environment node
//
// Book images synced through the object store (LESE-85.5), against an
// in-memory store. Skipped when DATABASE_URL is unset; point it at a
// throwaway database.
import { createHash, randomUUID } from "node:crypto";
import {
	BLOB_STORE_NOT_CONFIGURED,
	type BlobGetResponse,
	type BlobPrepareResponse,
	CONTENT_QUOTA_EXCEEDED,
	textOffset,
} from "@lesefluss/core";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import {
	syncBlobHolders,
	syncBlobs,
	syncBlobUploads,
	syncBookCopy,
	syncBookRevisions,
	syncBooks,
} from "~/db/schema";
import { contentUsage, rowBlobBytes } from "~/lib/content-quota";
import { catchUpCopies } from "~/lib/copy-revisions";
import { copyBookForUser } from "~/lib/social/copy-book";
import { Route as BlobGetRoute } from "~/routes/api/sync/blobs/$sha256";
import { Route as FinalizeRoute } from "~/routes/api/sync/blobs/finalize";
import { Route as PrepareRoute } from "~/routes/api/sync/blobs/prepare";
import { UPLOAD_RETAIN_MS } from "./access";
import { _setBlobStoreForTests, type BlobStore } from "./blob-store";
import { sweepBlobs, UNREFERENCED_GRACE_MS } from "./sweep";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);
// Upload and grace windows must hold whatever zone the database connection runs in.
process.env.PGOPTIONS = "-c TimeZone=Pacific/Kiritimati";

type Ctx = {
	request: Request;
	params: Record<string, string>;
	context: { user: { id: string } };
};
type Handler = (ctx: Ctx) => Promise<Response>;
const handlers = (route: { options: { server?: unknown } }) =>
	(route.options.server as { handlers: Record<string, Handler> }).handlers;

/** The S3 calls the server makes, kept in a map; signed URLs name the key they grant. */
function memoryStore() {
	const objects = new Map<string, { bytes: Buffer; mime: string }>();
	const store: BlobStore = {
		presignPut: (key, mime, bytes) => `mem://put/${key}?mime=${mime}&bytes=${bytes}`,
		presignGet: (key, mime) => `mem://get/${key}?mime=${mime}`,
		async read(key, maxBytes) {
			const object = objects.get(key);
			if (!object) return null;
			return object.bytes.byteLength > maxBytes ? { tooLarge: true } : { bytes: object.bytes };
		},
		async write(key, bytes, mime) {
			objects.set(key, { bytes, mime });
		},
		async remove(key) {
			objects.delete(key);
		},
	};
	/** What a client does with a signed PUT URL. */
	const put = (url: string, bytes: Buffer) => {
		const parsed = new URL(url);
		objects.set(parsed.pathname.slice(1), { bytes, mime: parsed.searchParams.get("mime") ?? "" });
	};
	return { store, objects, put };
}

/** A PNG header the server's sniffing accepts; `salt` makes the bytes, and so the hash, unique. */
function png(width: number, height: number, salt: string, padTo = 0): Buffer {
	const head = Buffer.alloc(24);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
	head.writeUInt32BE(13, 8);
	head.write("IHDR", 12, "ascii");
	head.writeUInt32BE(width, 16);
	head.writeUInt32BE(height, 20);
	const body = Buffer.concat([head, Buffer.from(salt)]);
	return padTo > body.byteLength
		? Buffer.concat([body, Buffer.alloc(padTo - body.byteLength)])
		: body;
}

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe.skipIf(!hasDb)("synced book images (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-blob-o-${run}`;
	const friend = `test-blob-f-${run}`;
	const stranger = `test-blob-s-${run}`;
	const all = [owner, friend, stranger];
	const mem = memoryStore();

	const image = png(40, 30, `figure-${run}`);
	const imageSha = sha(image);

	async function insertBook(userId: string, bookId: string, images: string[]) {
		await db.insert(syncBooks).values({
			userId,
			bookId,
			title: `Book ${bookId}`,
			content: "Some text.",
			originUserId: userId,
			originBookId: bookId,
			updatedAt: new Date(),
			markup: {
				formatVersion: 1,
				blocks: [],
				marks: [],
				headings: [],
				chapters: [],
				imageAnchors: images.map((image, i) => ({ at: textOffset(i), image })),
				pageBreaks: [],
			},
		});
	}

	function call(
		route: { options: { server?: unknown } },
		method: "GET" | "POST",
		as: string,
		opts: { body?: unknown; params?: Record<string, string> } = {},
	) {
		return handlers(route)[method]({
			request: new Request("http://localhost/api/sync/blobs", {
				method,
				...(opts.body !== undefined && {
					body: JSON.stringify(opts.body),
					headers: { "Content-Type": "application/json" },
				}),
			}),
			params: opts.params ?? {},
			context: { user: { id: as } },
		});
	}

	const prepare = (as: string, body: unknown) => call(PrepareRoute, "POST", as, { body });
	const finalize = (as: string, uploadId: string) =>
		call(FinalizeRoute, "POST", as, { body: { uploadId } });
	const get = (as: string, sha256: string) => call(BlobGetRoute, "GET", as, { params: { sha256 } });

	/** prepare, PUT, finalize, as a device does it. */
	async function upload(
		as: string,
		bytes: Buffer,
		claim: Partial<{ sha256: string; bytes: number; mime: string }> = {},
	) {
		const res = await prepare(as, {
			sha256: sha(bytes),
			bytes: bytes.byteLength,
			mime: "image/png",
			...claim,
		});
		const offer = (await res.json()) as BlobPrepareResponse;
		if (res.status !== 200 || offer.status !== "upload") return { prepared: res.status, offer };
		mem.put(offer.url, bytes);
		const done = await finalize(as, offer.uploadId);
		return { prepared: res.status, offer, finalized: done.status };
	}

	beforeAll(async () => {
		_setBlobStoreForTests(mem.store);
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		_setBlobStoreForTests(mem.store);
	});

	afterAll(async () => {
		_setBlobStoreForTests(undefined);
		const shas = (
			await db
				.select({ sha256: syncBlobHolders.sha256 })
				.from(syncBlobHolders)
				.where(inArray(syncBlobHolders.userId, all))
		).map((r) => r.sha256);
		if (shas.length > 0) await db.delete(syncBlobs).where(inArray(syncBlobs.sha256, shas));
		await db.delete(syncBlobHolders).where(inArray(syncBlobHolders.userId, all));
		await db.delete(syncBlobUploads).where(inArray(syncBlobUploads.userId, all));
		await db.delete(syncBookCopy).where(inArray(syncBookCopy.userId, all));
		await db.delete(syncBookRevisions).where(inArray(syncBookRevisions.originUserId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
	});

	test("refuses with a clear answer while the store is not configured", async () => {
		_setBlobStoreForTests(null);
		const res = await prepare(owner, {
			sha256: imageSha,
			bytes: image.byteLength,
			mime: "image/png",
		});
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ code: BLOB_STORE_NOT_CONFIGURED });
		expect((await get(owner, imageSha)).status).toBe(503);
	});

	test("refuses an image none of the account's books places", async () => {
		const res = await prepare(owner, {
			sha256: imageSha,
			bytes: image.byteLength,
			mime: "image/png",
		});
		expect(res.status).toBe(404);
	});

	test("refuses bad claims before signing anything", async () => {
		await insertBook(owner, "bad00001", [imageSha]);
		for (const body of [
			{ sha256: "ABC", bytes: 10, mime: "image/png" },
			{ sha256: imageSha, bytes: 0, mime: "image/png" },
			{ sha256: imageSha, bytes: 1024 * 1024 + 1, mime: "image/png" },
			{ sha256: imageSha, bytes: 10, mime: "image/svg+xml" },
			{ sha256: imageSha, bytes: 10, mime: "text/html" },
		]) {
			expect((await prepare(owner, body)).status).toBe(400);
		}
		await db.delete(syncBooks).where(eq(syncBooks.bookId, "bad00001"));
	});

	test("stores only bytes whose own hash, length and type match the claim", async () => {
		const decoy = png(10, 10, `decoy-${run}`);
		await insertBook(owner, "mism0001", [sha(decoy)]);
		// Different bytes under the decoy's hash.
		const wrongBytes = await upload(owner, png(10, 10, `other-${run}`, decoy.byteLength), {
			sha256: sha(decoy),
		});
		expect(wrongBytes.finalized).toBe(422);
		// A GIF declared as PNG.
		const gif = Buffer.concat([
			Buffer.from("GIF89a"),
			Buffer.from([10, 0, 10, 0]),
			Buffer.from(run),
		]);
		await insertBook(owner, "mism0002", [sha(gif)]);
		const wrongType = await upload(owner, gif);
		expect(wrongType.finalized).toBe(422);
		// A short upload.
		const short = await upload(owner, decoy, { bytes: decoy.byteLength + 5 });
		expect(short.finalized).toBe(422);

		const stored = await db
			.select()
			.from(syncBlobs)
			.where(inArray(syncBlobs.sha256, [sha(decoy), sha(gif)]));
		expect(stored).toHaveLength(0);
		const staging = [...mem.objects.keys()].filter((k) => k.startsWith("uploads/"));
		expect(staging).toHaveLength(0);
		const open = await db
			.select()
			.from(syncBlobUploads)
			.where(and(eq(syncBlobUploads.userId, owner), isNull(syncBlobUploads.closedAt)));
		expect(open).toHaveLength(0);
		await db.delete(syncBooks).where(inArray(syncBooks.bookId, ["mism0001", "mism0002"]));
	});

	test("refuses an image that declares more pixels than any device should decode (LESE-392)", async () => {
		const bomb = png(20_000, 20_000, `bomb-${run}`);
		const largestScan = png(5_000, 10_000, `scan-${run}`);
		await insertBook(owner, "pixl0001", [sha(bomb), sha(largestScan)]);
		expect((await upload(owner, bomb)).finalized).toBe(422);
		expect((await upload(owner, largestScan)).finalized).toBe(200);
		const stored = await db
			.select({ sha256: syncBlobs.sha256 })
			.from(syncBlobs)
			.where(inArray(syncBlobs.sha256, [sha(bomb), sha(largestScan)]));
		expect(stored.map((r) => r.sha256)).toEqual([sha(largestScan)]);
		await db.delete(syncBooks).where(eq(syncBooks.bookId, "pixl0001"));
	});

	test("an upload a device never finalized cannot be finalized by another account", async () => {
		await insertBook(owner, "foreign1", [imageSha]);
		const res = await prepare(owner, {
			sha256: imageSha,
			bytes: image.byteLength,
			mime: "image/png",
		});
		const offer = (await res.json()) as Extract<BlobPrepareResponse, { status: "upload" }>;
		mem.put(offer.url, image);
		expect((await finalize(stranger, offer.uploadId)).status).toBe(404);
		expect((await finalize(owner, offer.uploadId)).status).toBe(200);
	});

	test("the owner reads its stored image back with what the server measured", async () => {
		const res = await get(owner, imageSha);
		expect(res.status).toBe(200);
		expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
		const body = (await res.json()) as BlobGetResponse;
		expect(body).toMatchObject({
			mime: "image/png",
			bytes: image.byteLength,
			width: 40,
			height: 30,
		});
		expect(body.url).toBe(`mem://get/blobs/${imageSha}?mime=image/png`);
		expect(mem.objects.get(`blobs/${imageSha}`)?.bytes.equals(image)).toBe(true);
		const again = (await (
			await prepare(owner, { sha256: imageSha, bytes: image.byteLength, mime: "image/png" })
		).json()) as BlobPrepareResponse;
		expect(again.status).toBe("have");
	});

	test("an account that names someone else's hash learns nothing and reads nothing", async () => {
		await insertBook(stranger, "guess001", [imageSha]);
		expect((await get(stranger, imageSha)).status).toBe(404);
		const before = await contentUsage(db, stranger);
		const offer = (await (
			await prepare(stranger, { sha256: imageSha, bytes: image.byteLength, mime: "image/png" })
		).json()) as BlobPrepareResponse;
		// Upload, as for an image nobody stored: whether one exists stays hidden.
		expect(offer.status).toBe("upload");
		await db.delete(syncBlobUploads).where(eq(syncBlobUploads.userId, stranger));
		expect(await contentUsage(db, stranger)).toBe(before);
		// A stranger without a book placing it is refused alike.
		expect((await get(stranger, "f".repeat(64))).status).toBe(404);
		expect((await get(stranger, "not-a-hash")).status).toBe(404);
		await db.delete(syncBooks).where(eq(syncBooks.userId, stranger));
	});

	test("an account that has the bytes proves it by uploading, and then reads the stored copy", async () => {
		await insertBook(stranger, "proof001", [imageSha]);
		const result = await upload(stranger, image);
		expect(result.finalized).toBe(200);
		expect((await get(stranger, imageSha)).status).toBe(200);
		await db.delete(syncBooks).where(eq(syncBooks.userId, stranger));
		await db.delete(syncBlobHolders).where(eq(syncBlobHolders.userId, stranger));
	});

	test("a share copy reads the owner's images, counts them, and keeps them after the owner deletes the book", async () => {
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: owner,
				sourceBookId: "foreign1",
				recipientId: friend,
				via: "share",
			}),
		);
		expect((await get(friend, imageSha)).status).toBe(200);
		const rowBytes = async () => {
			const [row] = await db
				.select({ bytes: sql<string>`COALESCE(SUM(${rowBlobBytes}), 0)` })
				.from(syncBooks)
				.where(and(eq(syncBooks.userId, friend), eq(syncBooks.deleted, false)));
			return Number(row.bytes);
		};
		expect(await contentUsage(db, friend)).toBe((await rowBytes()) + image.byteLength);
		// A second book of the friend's that can read the image: it still counts once.
		await db.insert(syncBlobHolders).values({ userId: friend, sha256: imageSha });
		await insertBook(friend, "twice001", [imageSha]);
		expect(await contentUsage(db, friend)).toBe((await rowBytes()) + image.byteLength);
		await db.delete(syncBooks).where(eq(syncBooks.bookId, "twice001"));
		await db.delete(syncBlobHolders).where(eq(syncBlobHolders.userId, friend));

		await db
			.update(syncBooks)
			.set({ deleted: true, content: null, markup: null })
			.where(eq(syncBooks.userId, owner));
		expect((await get(owner, imageSha)).status).toBe(404);
		expect((await get(friend, imageSha)).status).toBe(200);

		// Still placed by the copy: the sweep keeps it.
		await sweepBlobs(mem.store, new Date(Date.now() + 2 * UNREFERENCED_GRACE_MS));
		expect(mem.objects.has(`blobs/${imageSha}`)).toBe(true);
		expect((await get(friend, imageSha)).status).toBe(200);

		await db
			.update(syncBooks)
			.set({ deleted: true, markup: null })
			.where(eq(syncBooks.bookId, copy.bookId));
		expect((await get(friend, imageSha)).status).toBe(404);
	});

	test("the sweep removes an image once no live book has placed it for the grace period", async () => {
		await sweepBlobs(mem.store);
		const [marked] = await db.select().from(syncBlobs).where(eq(syncBlobs.sha256, imageSha));
		expect(marked?.unreferencedSince).not.toBeNull();
		expect(mem.objects.has(`blobs/${imageSha}`)).toBe(true);

		await sweepBlobs(mem.store, new Date(Date.now() + 2 * UNREFERENCED_GRACE_MS));
		expect(mem.objects.has(`blobs/${imageSha}`)).toBe(false);
		expect(await db.select().from(syncBlobs).where(eq(syncBlobs.sha256, imageSha))).toHaveLength(0);
		expect(
			await db.select().from(syncBlobHolders).where(eq(syncBlobHolders.sha256, imageSha)),
		).toHaveLength(0);
	});

	test("an upload over the quota is refused with the quota answer, and pending uploads count", async () => {
		const big = png(100, 100, `big-${run}`, 600);
		const bigger = png(100, 100, `bigger-${run}`, 600);
		await insertBook(owner, "quota001", [sha(big), sha(bigger)]);
		const used = await contentUsage(db, owner);
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 1000));

		const first = await prepare(owner, {
			sha256: sha(big),
			bytes: big.byteLength,
			mime: "image/png",
		});
		expect(first.status).toBe(200);
		// Asking again for the same image reuses its upload rather than counting it twice.
		const repeat = (await (
			await prepare(owner, { sha256: sha(big), bytes: big.byteLength, mime: "image/png" })
		).json()) as Extract<BlobPrepareResponse, { status: "upload" }>;
		expect(repeat.uploadId).toBe(((await first.json()) as { uploadId: string }).uploadId);

		const second = await prepare(owner, {
			sha256: sha(bigger),
			bytes: bigger.byteLength,
			mime: "image/png",
		});
		expect(second.status).toBe(413);
		expect(await second.json()).toMatchObject({ code: CONTENT_QUOTA_EXCEEDED });

		// Finalized, the image still counts once.
		mem.put(repeat.url, big);
		expect((await finalize(owner, repeat.uploadId)).status).toBe(200);
		expect(await contentUsage(db, owner)).toBe(used + big.byteLength);
		expect(
			(await prepare(owner, { sha256: sha(bigger), bytes: bigger.byteLength, mime: "image/png" }))
				.status,
		).toBe(413);
	});

	test("a share copy that would pass the recipient's quota with its images is refused", async () => {
		const used = await contentUsage(db, friend);
		const [{ text }] = await db
			.select({ text: sql<number>`octet_length(content) + octet_length(markup::text)` })
			.from(syncBooks)
			.where(eq(syncBooks.bookId, "quota001"));
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + Number(text) + 10));
		await expect(
			db.transaction((tx) =>
				copyBookForUser(tx, {
					sourceUserId: owner,
					sourceBookId: "quota001",
					recipientId: friend,
					via: "share",
				}),
			),
		).rejects.toMatchObject({ code: "quota_exceeded" });
	});

	test("an image dropped from every book still counts until the sweep removes it", async () => {
		const dropped = png(20, 20, `dropped-${run}`, 400);
		await insertBook(owner, "drop0001", [sha(dropped)]);
		const before = await contentUsage(db, owner);
		expect((await upload(owner, dropped)).finalized).toBe(200);
		expect(await contentUsage(db, owner)).toBe(before + dropped.byteLength);

		await db
			.update(syncBooks)
			.set({ markup: sql`jsonb_set(markup, '{imageAnchors}', '[]'::jsonb)` })
			.where(eq(syncBooks.bookId, "drop0001"));
		const unplaced = await contentUsage(db, owner);
		expect(unplaced).toBeGreaterThanOrEqual(dropped.byteLength);
		// A book that names the hash but can never read it keeps nothing alive.
		await insertBook(stranger, "keep0001", [sha(dropped)]);
		await sweepBlobs(mem.store);
		await sweepBlobs(mem.store, new Date(Date.now() + 2 * UNREFERENCED_GRACE_MS));
		expect(mem.objects.has(`blobs/${sha(dropped)}`)).toBe(false);
		expect(await contentUsage(db, owner)).toBe(unplaced - dropped.byteLength);
		await db.delete(syncBooks).where(inArray(syncBooks.bookId, ["drop0001", "keep0001"]));
	});

	test("a copy catches up to an owner revision only when its new images fit the quota", async () => {
		await insertBook(owner, "catch001", []);
		const copy = await db.transaction((tx) =>
			copyBookForUser(tx, {
				sourceUserId: owner,
				sourceBookId: "catch001",
				recipientId: friend,
				via: "share",
			}),
		);
		const added = png(30, 30, `catch-${run}`, 800);
		await db
			.update(syncBooks)
			.set({
				contentRev: 2,
				markup: sql`jsonb_set(markup, '{imageAnchors}', ${JSON.stringify([{ at: textOffset(0), image: sha(added) }])}::jsonb)`,
			})
			.where(and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, "catch001")));
		await db.insert(syncBookRevisions).values({
			originUserId: owner,
			originBookId: "catch001",
			rev: 2,
			fromRev: 1,
			runs: [{ from: 0, to: 0, length: "Some text.".length }],
			contentHash: sha(Buffer.from("Some text.")),
		});
		expect((await upload(owner, added)).finalized).toBe(200);
		const copyRev = async () =>
			(
				await db
					.select({ rev: syncBooks.contentRev })
					.from(syncBooks)
					.where(and(eq(syncBooks.userId, friend), eq(syncBooks.bookId, copy.bookId)))
			)[0]?.rev;

		const used = await contentUsage(db, friend);
		// Room for the longer markup, not for the image it places.
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 400));
		await db.transaction((tx) => catchUpCopies(tx, friend));
		expect(await copyRev()).toBe(1);

		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 400 + added.byteLength));
		await db.transaction((tx) => catchUpCopies(tx, friend));
		expect(await copyRev()).toBe(2);
		expect((await get(friend, sha(added))).status).toBe(200);
	});

	test("a signed PUT used again after finalize leaves nothing behind once the sweep runs", async () => {
		const again = png(12, 12, `again-${run}`);
		await insertBook(owner, "again001", [sha(again)]);
		const { offer, finalized } = await upload(owner, again);
		expect(finalized).toBe(200);
		const { uploadId, url } = offer as Extract<BlobPrepareResponse, { status: "upload" }>;
		mem.put(url, Buffer.from("anything"));
		expect((await finalize(owner, uploadId)).status).toBe(404);

		await sweepBlobs(mem.store);
		expect(mem.objects.has(`uploads/${uploadId}`)).toBe(true);
		await sweepBlobs(mem.store, new Date(Date.now() + UPLOAD_RETAIN_MS + 60_000));
		expect(mem.objects.has(`uploads/${uploadId}`)).toBe(false);
		expect(
			await db.select().from(syncBlobUploads).where(eq(syncBlobUploads.id, uploadId)),
		).toHaveLength(0);
		await db.delete(syncBooks).where(eq(syncBooks.bookId, "again001"));
	});

	test("expired uploads and their staging objects are dropped", async () => {
		const [pending] = await db
			.insert(syncBlobUploads)
			.values({
				userId: owner,
				sha256: "e".repeat(64),
				bytes: 10,
				mime: "image/png",
				createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000),
			})
			.returning();
		await mem.store.write(`uploads/${pending.id}`, Buffer.from("x"), "image/png");
		await sweepBlobs(mem.store);
		expect(
			await db.select().from(syncBlobUploads).where(eq(syncBlobUploads.id, pending.id)),
		).toHaveLength(0);
		expect(mem.objects.has(`uploads/${pending.id}`)).toBe(false);
		expect((await finalize(owner, pending.id)).status).toBe(404);
	});
});
