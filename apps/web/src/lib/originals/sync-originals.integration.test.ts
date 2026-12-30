// @vitest-environment node
//
// Original files synced as multipart uploads (LESE-264.3), against an
// in-memory store that enforces the signed part checksums like S3 does.
// Skipped when DATABASE_URL is unset; point it at a throwaway database.
import { createHash, randomUUID } from "node:crypto";
import {
	BLOB_STORE_NOT_CONFIGURED,
	CONTENT_QUOTA_EXCEEDED,
	ORIGINAL_PART_BYTES,
	type OriginalDownloadResponse,
	type OriginalListResponse,
	type OriginalPartsResponse,
	type OriginalQuotaExceeded,
	type OriginalReserveResponse,
	type SyncBook,
	type SyncPayload,
} from "@lesefluss/core";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBooks, syncOriginalFiles } from "~/db/schema";
import { clearUserCloudData, deleteUserAccount } from "~/lib/account-deletion";
import {
	contentQuotaBytes,
	contentUsage,
	fitPushToContentQuota,
	lockContentQuota,
} from "~/lib/content-quota";
import { cors } from "~/lib/cors-middleware";
import { requireAuth } from "~/lib/session-middleware";
import { Route as SyncRoute } from "~/routes/api/sync";
import { Route as CompleteRoute } from "~/routes/api/sync/originals/complete";
import { Route as DownloadRoute } from "~/routes/api/sync/originals/download";
import { Route as ListRoute } from "~/routes/api/sync/originals/list";
import { Route as PartsRoute } from "~/routes/api/sync/originals/parts";
import { Route as RemoveRoute } from "~/routes/api/sync/originals/remove";
import { Route as ReserveRoute } from "~/routes/api/sync/originals/reserve";
import {
	_setOriginalStoreForTests,
	compositeSha256,
	type OriginalStore,
	originalKey,
	type StoredPart,
} from "./original-store";
import {
	_settleOriginalReleasesForTests,
	COMPLETE_CLAIM_MS,
	MAX_PENDING_ORIGINALS,
	REMOVE_CLAIM_MS,
	sweepOriginals,
} from "./service";
import { RESERVATION_TTL_MS } from "./usage";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: { name: "requireAuth" } }));
/** Rate limit keys starting with one of these are refused. */
const refusedLimits = vi.hoisted(() => new Set<string>());
vi.mock("~/lib/rate-limit", () => ({
	checkLimit: (key: string) =>
		[...refusedLimits].some((prefix) => key.startsWith(prefix))
			? { ok: false, retryAfter: 60 }
			: { ok: true },
}));

const hasDb = Boolean(process.env.DATABASE_URL);
// Reservation expiry must hold whatever zone the database connection runs in.
process.env.PGOPTIONS = "-c TimeZone=Pacific/Kiritimati";

type Ctx = { request: Request; params: Record<string, string>; context: { user: { id: string } } };
type Handler = (ctx: Ctx) => Promise<Response>;
const server = (route: { options: { server?: unknown } }) =>
	route.options.server as { middleware: unknown[]; handlers: Record<string, Handler> };
const handlers = (route: { options: { server?: unknown } }) => server(route).handlers;

test("every original route runs behind CORS and the session check", () => {
	for (const route of [
		ReserveRoute,
		PartsRoute,
		CompleteRoute,
		DownloadRoute,
		ListRoute,
		RemoveRoute,
	]) {
		expect(server(route).middleware).toEqual([cors, requireAuth]);
	}
});

const hex = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const b64 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("base64");

/**
 * Multipart uploads in maps. A part PUT is refused unless its length and SHA-256 are the signed ones.
 * `server`: a store configured without checksums (S3_CHECKSUMS=server); `ignores`: one configured
 * with them that neither checks nor reports them. Both take any bytes of the signed length.
 */
function memoryStore(mode: "sha256" | "server" | "ignores" = "sha256") {
	const uploads = new Map<string, { key: string; parts: Map<number, StoredPart> }>();
	const objects = new Map<string, { bytes: number; sha256: string | null }>();
	const partBytes = new Map<string, Buffer>();
	const contents = new Map<string, Buffer>();
	const calls: string[] = [];
	const checks = mode === "sha256";
	const store: OriginalStore = {
		checksums: mode === "server" ? "server" : "sha256",
		async createUpload(key) {
			calls.push(`create ${key}`);
			const id = randomUUID();
			uploads.set(id, { key, parts: new Map() });
			return id;
		},
		presignPart(key, uploadId, partNumber, bytes, sha256) {
			const url = new URL(`mem://part/${key}`);
			url.search = new URLSearchParams({
				uploadId,
				partNumber: String(partNumber),
				bytes: String(bytes),
				sha256,
			}).toString();
			return {
				url: url.toString(),
				headers:
					mode === "server" ? {} : ({ "x-amz-checksum-sha256": sha256 } as Record<string, string>),
			};
		},
		async listParts(_key, uploadId) {
			const upload = uploads.get(uploadId);
			return upload ? [...upload.parts.values()].sort((a, b) => a.partNumber - b.partNumber) : null;
		},
		async completeUpload(key, uploadId, parts) {
			calls.push(`complete ${key}`);
			const upload = uploads.get(uploadId);
			if (!upload) throw new Error("no such upload");
			uploads.delete(uploadId);
			const digests = parts.map((p) => Buffer.from(p.sha256 ?? "", "base64").toString("hex"));
			objects.set(key, {
				bytes: parts.reduce((sum, p) => sum + p.bytes, 0),
				sha256: checks ? compositeSha256(digests) : null,
			});
			contents.set(
				key,
				Buffer.concat(
					parts.map((p) => partBytes.get(`${uploadId}:${p.partNumber}`) ?? Buffer.alloc(0)),
				),
			);
		},
		async abortUpload(key, uploadId) {
			calls.push(`abort ${key}`);
			uploads.delete(uploadId);
		},
		async head(key) {
			return objects.get(key) ?? null;
		},
		async hashParts(key, size) {
			calls.push(`hash ${key}`);
			const body = contents.get(key);
			if (!body) return null;
			const hexes: string[] = [];
			for (let at = 0; at < body.byteLength; at += size)
				hexes.push(hex(body.subarray(at, at + size)));
			return hexes;
		},
		async remove(key) {
			calls.push(`remove ${key}`);
			objects.delete(key);
			contents.delete(key);
		},
		presignGet: (key) =>
			`mem://get/${key}?response-content-type=application/octet-stream&response-content-disposition=attachment`,
	};
	/** What a client does with a signed part URL; false where the store would refuse the bytes. */
	const put = (signed: string, bytes: Buffer): boolean => {
		const url = new URL(signed);
		const upload = uploads.get(url.searchParams.get("uploadId") ?? "");
		if (!upload) return false;
		if (Number(url.searchParams.get("bytes")) !== bytes.byteLength) return false;
		if (checks && url.searchParams.get("sha256") !== b64(bytes)) return false;
		const partNumber = Number(url.searchParams.get("partNumber"));
		upload.parts.set(partNumber, {
			partNumber,
			etag: `"${hex(bytes).slice(0, 32)}"`,
			bytes: bytes.byteLength,
			sha256: checks ? b64(bytes) : null,
		});
		partBytes.set(`${url.searchParams.get("uploadId")}:${partNumber}`, Buffer.from(bytes));
		return true;
	};
	return { store, uploads, objects, calls, put };
}

/** A file and its part manifest, as the client computes them. */
function file(salt: string, bytes = 64): { bytes: Buffer; sha256: string; parts: string[] } {
	const body = Buffer.alloc(bytes, salt);
	const parts: string[] = [];
	for (let at = 0; at < bytes; at += ORIGINAL_PART_BYTES) {
		parts.push(hex(body.subarray(at, at + ORIGINAL_PART_BYTES)));
	}
	return { bytes: body, sha256: hex(body), parts };
}

describe.skipIf(!hasDb)("synced original files (integration)", () => {
	const run = randomUUID().slice(0, 8);
	const owner = `test-orig-o-${run}`;
	const friend = `test-orig-f-${run}`;
	const stranger = `test-orig-s-${run}`;
	const all = [owner, friend, stranger];
	let mem = memoryStore();

	async function insertBook(
		userId: string,
		bookId: string,
		sourceSha256: string,
		deleted = false,
		positionUnit: "word" | "page" = "word",
	) {
		await db.insert(syncBooks).values({
			positionUnit,
			userId,
			bookId,
			title: `Book ${bookId}`,
			content: deleted ? null : "",
			originUserId: userId,
			originBookId: bookId,
			updatedAt: new Date(),
			sourceSha256,
			deleted,
		});
	}

	function call(
		route: { options: { server?: unknown } },
		method: "GET" | "POST",
		as: string,
		opts: { body?: unknown; query?: string } = {},
	) {
		return handlers(route)[method]({
			request: new Request(`http://localhost/api/sync/originals${opts.query ?? ""}`, {
				method,
				...(opts.body !== undefined && {
					body: JSON.stringify(opts.body),
					headers: { "Content-Type": "application/json" },
				}),
			}),
			params: {},
			context: { user: { id: as } },
		});
	}

	const reserve = (as: string, body: object) =>
		call(ReserveRoute, "POST", as, { body: { partBytes: ORIGINAL_PART_BYTES, ...body } });
	const parts = (as: string, uploadId: string, from: number) =>
		call(PartsRoute, "POST", as, { body: { uploadId, from } });
	const complete = (as: string, uploadId: string) =>
		call(CompleteRoute, "POST", as, { body: { uploadId } });
	const download = (as: string, bookId: string) =>
		call(DownloadRoute, "GET", as, { query: `/download?bookId=${encodeURIComponent(bookId)}` });

	async function reserveFor(
		as: string,
		bookId: string,
		f: ReturnType<typeof file>,
		unasked?: true,
	) {
		const body = { bookId, sha256: f.sha256, bytes: f.bytes.byteLength, parts: f.parts };
		return reserve(as, unasked ? { ...body, unasked } : body);
	}

	/** reserve, PUT every part, complete, as a device does it. */
	async function upload(as: string, bookId: string, f: ReturnType<typeof file>, unasked?: true) {
		const res = await reserveFor(as, bookId, f, unasked);
		const offer = (await res.json()) as OriginalReserveResponse;
		if (offer.status !== "upload") return { offer, status: res.status };
		const window = (await (await parts(as, offer.uploadId, 1)).json()) as OriginalPartsResponse;
		for (const part of window.parts) {
			const at = (part.partNumber - 1) * ORIGINAL_PART_BYTES;
			expect(mem.put(part.url, f.bytes.subarray(at, at + ORIGINAL_PART_BYTES))).toBe(true);
		}
		const done = await complete(as, offer.uploadId);
		return { offer, status: done.status };
	}

	const rows = (userId: string) =>
		db.select().from(syncOriginalFiles).where(eq(syncOriginalFiles.userId, userId));

	beforeAll(async () => {
		await db
			.insert(user)
			.values(all.map((id) => ({ id, name: `Name ${id}`, email: `${id}@example.test` })));
	});

	afterEach(async () => {
		refusedLimits.clear();
		vi.unstubAllEnvs();
		mem = memoryStore();
		_setOriginalStoreForTests(mem.store);
		await db.delete(syncOriginalFiles).where(inArray(syncOriginalFiles.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
	});

	afterAll(async () => {
		_setOriginalStoreForTests(undefined);
		await db.delete(syncOriginalFiles).where(inArray(syncOriginalFiles.userId, all));
		await db.delete(syncBooks).where(inArray(syncBooks.userId, all));
		await db.delete(user).where(inArray(user.id, all));
	});

	test("refuses with a clear answer while the store is not configured", async () => {
		_setOriginalStoreForTests(null);
		const res = await reserve(owner, {});
		expect(res.status).toBe(503);
		expect(await res.json()).toMatchObject({ code: BLOB_STORE_NOT_CONFIGURED });
	});

	test("a file goes up in parts, counts against the quota and comes back as an attachment", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`a-${run}`, 2 * ORIGINAL_PART_BYTES + 100);
		await insertBook(owner, "b1", f.sha256);
		const before = await contentUsage(db, owner);
		// Measured checksums need no server hash, so its limit never refuses them.
		refusedLimits.add("sync-originals-hash:");

		const res = await upload(owner, "b1", f);
		expect(res.status).toBe(200);
		expect(res.offer).toMatchObject({
			status: "upload",
			partCount: 3,
			partBytes: ORIGINAL_PART_BYTES,
		});
		expect(mem.objects.get(originalKey(owner, f.sha256))?.bytes).toBe(f.bytes.byteLength);
		const [row] = await rows(owner);
		expect(row).toMatchObject({
			state: "ready",
			expiresAt: null,
			partSha256: null,
			storeUploadId: null,
		});
		expect(await contentUsage(db, owner)).toBe(before + f.bytes.byteLength);

		expect(await (await reserveFor(owner, "b1", f)).json()).toEqual({ status: "have" });

		const got = await download(owner, "b1");
		expect(got.status).toBe(200);
		expect(got.headers.get("cache-control")).toBe("no-store");
		const body = (await got.json()) as OriginalDownloadResponse;
		expect(body).toMatchObject({ bytes: f.bytes.byteLength, sha256: f.sha256 });
		expect(body.url).toContain(`originals/${owner}/${f.sha256}`);
		expect(body.url).toContain("response-content-type=application/octet-stream");
		expect(body.url).toContain("response-content-disposition=attachment");
	});

	test("a reservation names the account's own live book, its fingerprint and a matching manifest", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`v-${run}`);
		await insertBook(owner, "v1", f.sha256);
		await insertBook(owner, "gone", f.sha256, true);
		const base = { bookId: "v1", sha256: f.sha256, bytes: f.bytes.byteLength, parts: f.parts };

		for (const bad of [
			{ ...base, sha256: f.sha256.toUpperCase() },
			{ ...base, sha256: `${f.sha256}0` },
			{ ...base, parts: [...f.parts, f.parts[0]] },
			{ ...base, parts: ["../etc"] },
			{ ...base, bytes: 0 },
			{ ...base, bytes: 1.5 },
			{ ...base, bookId: "" },
			{ ...base, partBytes: 1024 * 1024 },
			// One part is the whole file: its hash must be the fingerprint.
			{ ...base, parts: [file(`v3-${run}`).sha256] },
		]) {
			expect((await reserve(owner, bad)).status, JSON.stringify(bad)).toBe(400);
		}
		expect((await reserve(stranger, base)).status).toBe(404);
		expect((await reserve(stranger, { ...base, userId: owner })).status).toBe(404);
		expect((await reserve(owner, { ...base, bookId: "gone" })).status).toBe(404);
		const other = file(`v2-${run}`);
		expect(
			(await reserve(owner, { ...base, sha256: other.sha256, parts: other.parts })).status,
		).toBe(404);
		expect(mem.calls).toEqual([]);
	});

	test("a file that does not fit is refused with the numbers before the store is asked", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`q-${run}`, 1000);
		await insertBook(owner, "q1", f.sha256);
		const used = await contentUsage(db, owner);
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 999));

		const res = await reserveFor(owner, "q1", f);
		expect(res.status).toBe(413);
		expect(await res.json()).toEqual({
			error: expect.any(String),
			code: CONTENT_QUOTA_EXCEEDED,
			needed: 1000,
			free: 999,
			quota: used + 999,
		} satisfies OriginalQuotaExceeded);
		expect(mem.calls).toEqual([]);
		expect(await rows(owner)).toEqual([]);
	});

	test("two devices reserving at once never both get the same free space", async () => {
		_setOriginalStoreForTests(mem.store);
		const a = file(`c1-${run}`, 600);
		const b = file(`c2-${run}`, 600);
		await insertBook(owner, "c1", a.sha256);
		await insertBook(owner, "c2", b.sha256);
		const used = await contentUsage(db, owner);
		vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 1000));

		const statuses = (
			await Promise.all([reserveFor(owner, "c1", a), reserveFor(owner, "c2", b)])
		).map((r) => r.status);
		expect(statuses.sort()).toEqual([200, 413]);
		expect(await contentUsage(db, owner)).toBe(used + 600);
	});

	test("an open reservation holds its space until it expires, then frees it and its upload", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`e-${run}`, 500);
		await insertBook(owner, "e1", f.sha256);
		const used = await contentUsage(db, owner);

		const offer = (await (await reserveFor(owner, "e1", f)).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		expect(Math.abs(offer.expiresAt - (Date.now() + RESERVATION_TTL_MS))).toBeLessThan(60_000);
		expect(await contentUsage(db, owner)).toBe(used + 500);
		// The same reservation again resumes it; a different manifest for the same file is refused.
		expect(await (await reserveFor(owner, "e1", f)).json()).toEqual(offer);
		const changed = { bookId: "e1", sha256: f.sha256, bytes: 501, parts: f.parts };
		expect((await reserve(owner, changed)).status).toBe(409);

		await db
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(eq(syncOriginalFiles.userId, owner));
		expect(await contentUsage(db, owner)).toBe(used);
		expect((await parts(owner, offer.uploadId, 1)).status).toBe(404);
		expect((await complete(owner, offer.uploadId)).status).toBe(404);

		const again = (await (await reserveFor(owner, "e1", f)).json()) as OriginalReserveResponse;
		expect(again.status === "upload" && again.uploadId).not.toBe(offer.uploadId);
		expect(mem.calls.filter((c) => c.startsWith("abort"))).toHaveLength(1);
	});

	test(`at most ${MAX_PENDING_ORIGINALS} uploads are open per account`, async () => {
		_setOriginalStoreForTests(mem.store);
		const files = Array.from({ length: MAX_PENDING_ORIGINALS + 1 }, (_, i) => file(`p${i}-${run}`));
		for (const [i, f] of files.entries()) await insertBook(owner, `p${i}`, f.sha256);
		for (const [i, f] of files.slice(0, -1).entries()) {
			expect((await reserveFor(owner, `p${i}`, f)).status).toBe(200);
		}
		const res = await reserveFor(owner, `p${MAX_PENDING_ORIGINALS}`, files[MAX_PENDING_ORIGINALS]);
		expect(res.status).toBe(429);
		await insertBook(friend, "p0", files[0].sha256);
		expect((await reserveFor(friend, "p0", files[0])).status).toBe(200);

		await db
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(
				and(eq(syncOriginalFiles.userId, owner), eq(syncOriginalFiles.sha256, files[0].sha256)),
			);
		expect(
			(await reserveFor(owner, `p${MAX_PENDING_ORIGINALS}`, files[MAX_PENDING_ORIGINALS])).status,
		).toBe(200);
	});

	test("part URLs come in windows of 8, bound to each part's length and checksum, for the owner only", async () => {
		_setOriginalStoreForTests(mem.store);
		const bytes = 8 * ORIGINAL_PART_BYTES + 1;
		const sha256 = "a".repeat(64);
		const manifest = Array.from({ length: 9 }, (_, i) => i.toString(16).repeat(64));
		await insertBook(owner, "w1", sha256);
		const offer = (await (
			await reserve(owner, { bookId: "w1", sha256, bytes, parts: manifest })
		).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		expect(offer.partCount).toBe(9);

		await db
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(Date.now() + 60_000) })
			.where(eq(syncOriginalFiles.userId, owner));
		const first = (await (await parts(owner, offer.uploadId, 1)).json()) as OriginalPartsResponse;
		// Asking for part URLs renews the reservation.
		expect(first.expiresAt).toBeGreaterThan(Date.now() + RESERVATION_TTL_MS - 60_000);
		expect(first.parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(first.parts[0].headers["x-amz-checksum-sha256"]).toBe(
			Buffer.from(manifest[0], "hex").toString("base64"),
		);
		const last = (await (await parts(owner, offer.uploadId, 9)).json()) as OriginalPartsResponse;
		expect(last.parts).toHaveLength(1);
		expect(new URL(last.parts[0].url).searchParams.get("bytes")).toBe("1");
		expect((await parts(owner, offer.uploadId, 10)).status).toBe(400);
		expect((await parts(owner, offer.uploadId, 0)).status).toBe(400);
		expect((await parts(owner, "not-a-uuid", 1)).status).toBe(400);
		expect((await parts(stranger, offer.uploadId, 1)).status).toBe(404);
		expect((await complete(stranger, offer.uploadId)).status).toBe(404);
		expect((await complete(owner, "not-a-uuid")).status).toBe(400);
	});

	test("bytes that do not match a part's signed checksum are refused by the store", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`r-${run}`, 100);
		await insertBook(owner, "r1", f.sha256);
		const offer = (await (await reserveFor(owner, "r1", f)).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		const [part] = ((await (await parts(owner, offer.uploadId, 1)).json()) as OriginalPartsResponse)
			.parts;
		expect(mem.put(part.url, Buffer.alloc(100, "x"))).toBe(false);
		expect(mem.put(part.url, f.bytes.subarray(0, 99))).toBe(false);

		const res = await complete(owner, offer.uploadId);
		expect(res.status).toBe(409);
		expect(await res.json()).toMatchObject({ missingParts: [1] });
		expect(await rows(owner)).toHaveLength(1);
	});

	test("a stored part or object that is not the reserved one deletes the upload and frees the space", async () => {
		_setOriginalStoreForTests(mem.store);
		const used = await contentUsage(db, owner);
		for (const [i, tamper] of [
			(p: StoredPart) => ({ ...p, sha256: b64(Buffer.from("other")) }),
			(p: StoredPart) => ({ ...p, bytes: p.bytes + 1 }),
			(p: StoredPart) => ({ ...p, sha256: null }),
		].entries()) {
			const f = file(`t${i}-${run}`, 100);
			await insertBook(owner, `t${i}`, f.sha256);
			const offer = (await (await reserveFor(owner, `t${i}`, f)).json()) as OriginalReserveResponse;
			if (offer.status !== "upload") throw new Error("expected an upload");
			const [part] = (
				(await (await parts(owner, offer.uploadId, 1)).json()) as OriginalPartsResponse
			).parts;
			mem.put(part.url, f.bytes);
			const upload = mem.uploads.get([...mem.uploads.keys()].at(-1) ?? "");
			const stored = upload?.parts.get(1);
			if (!upload || !stored) throw new Error("expected a stored part");
			upload.parts.set(1, tamper(stored));

			expect((await complete(owner, offer.uploadId)).status).toBe(422);
			expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
		}
		expect(await rows(owner)).toEqual([]);
		expect(await contentUsage(db, owner)).toBe(used);
		expect(mem.calls.filter((c) => c.startsWith("abort"))).toHaveLength(3);

		// A whole object that does not measure up is removed too.
		const f = file(`h-${run}`, 100);
		await insertBook(owner, "h1", f.sha256);
		const head = mem.store.head;
		mem.store.head = async () => ({ bytes: 100, sha256: "AAAA-1" });
		expect((await upload(owner, "h1", f)).status).toBe(422);
		mem.store.head = head;
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
		expect(await rows(owner)).toEqual([]);
	});

	for (const mode of ["server", "ignores"] as const) {
		test(`without store checksums (${mode}) the server hashes the object and refuses other bytes (LESE-353)`, async () => {
			mem = memoryStore(mode);
			_setOriginalStoreForTests(mem.store);
			const used = await contentUsage(db, owner);

			const good = file(`fg-${mode}-${run}`, ORIGINAL_PART_BYTES + 100);
			await insertBook(owner, `fg-${mode}`, good.sha256);
			expect((await upload(owner, `fg-${mode}`, good)).status).toBe(200);
			expect(mem.objects.has(originalKey(owner, good.sha256))).toBe(true);
			expect(mem.calls).toContain(`hash ${originalKey(owner, good.sha256)}`);

			const bad = file(`fb-${mode}-${run}`, ORIGINAL_PART_BYTES + 100);
			await insertBook(owner, `fb-${mode}`, bad.sha256);
			const offer = (await (
				await reserveFor(owner, `fb-${mode}`, bad)
			).json()) as OriginalReserveResponse;
			if (offer.status !== "upload") throw new Error("expected an upload");
			const window = (await (
				await parts(owner, offer.uploadId, 1)
			).json()) as OriginalPartsResponse;
			for (const part of window.parts) {
				const at = (part.partNumber - 1) * ORIGINAL_PART_BYTES;
				const bytes = Buffer.from(bad.bytes.subarray(at, at + ORIGINAL_PART_BYTES));
				if (part.partNumber === 2) bytes[0] ^= 0xff;
				expect(mem.put(part.url, bytes)).toBe(true);
			}
			expect((await complete(owner, offer.uploadId)).status).toBe(422);
			expect(mem.objects.has(originalKey(owner, bad.sha256))).toBe(false);
			expect((await rows(owner)).map((r) => r.sha256)).toEqual([good.sha256]);
			expect(await contentUsage(db, owner)).toBe(used + good.bytes.byteLength);
		});
	}

	test("a store that measured some parts but not others is refused, the upload discarded (LESE-354)", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`mx-${run}`, ORIGINAL_PART_BYTES + 100);
		await insertBook(owner, "mx", f.sha256);
		const offer = (await (await reserveFor(owner, "mx", f)).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		const window = (await (await parts(owner, offer.uploadId, 1)).json()) as OriginalPartsResponse;
		for (const part of window.parts) {
			const at = (part.partNumber - 1) * ORIGINAL_PART_BYTES;
			expect(mem.put(part.url, f.bytes.subarray(at, at + ORIGINAL_PART_BYTES))).toBe(true);
		}
		const upload = mem.uploads.get([...mem.uploads.keys()].at(-1) ?? "");
		const second = upload?.parts.get(2);
		if (!upload || !second) throw new Error("expected a stored part");
		upload.parts.set(2, { ...second, sha256: null });

		expect((await complete(owner, offer.uploadId)).status).toBe(422);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
		expect(mem.calls).not.toContain(`complete ${originalKey(owner, f.sha256)}`);
		expect(await rows(owner)).toEqual([]);
	});

	test("past the hourly server hashes a complete answers 429 and keeps the upload; a later retry stores it (LESE-354)", async () => {
		mem = memoryStore("server");
		_setOriginalStoreForTests(mem.store);
		const f = file(`rl-${run}`, ORIGINAL_PART_BYTES + 100);
		await insertBook(owner, "rl", f.sha256);
		refusedLimits.add(`sync-originals-hash:${owner}`);
		const first = await upload(owner, "rl", f);
		expect(first.status).toBe(429);
		expect(mem.calls).not.toContain(`hash ${originalKey(owner, f.sha256)}`);
		expect((await rows(owner)).map((r) => [r.state, r.completingSince])).toEqual([
			["pending", null],
		]);

		refusedLimits.clear();
		if (first.offer.status !== "upload") throw new Error("expected an upload");
		expect((await complete(owner, first.offer.uploadId)).status).toBe(200);
		expect(mem.calls).toContain(`hash ${originalKey(owner, f.sha256)}`);
		expect((await rows(owner)).map((r) => r.state)).toEqual(["ready"]);
	});

	test("two accounts with the same file each keep their own copy", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`s-${run}`, 300);
		await insertBook(owner, "s1", f.sha256);
		await insertBook(friend, "s1", f.sha256);
		expect((await upload(owner, "s1", f)).status).toBe(200);
		const second = await upload(friend, "s1", f);
		expect(second.offer.status).toBe("upload");
		expect(second.status).toBe(200);
		expect(originalKey(owner, f.sha256)).not.toBe(originalKey(friend, f.sha256));
		expect(mem.objects.size).toBe(2);

		await mem.store.remove(originalKey(owner, f.sha256));
		await db.delete(syncOriginalFiles).where(eq(syncOriginalFiles.userId, owner));
		const got = (await (await download(friend, "s1")).json()) as OriginalDownloadResponse;
		expect(got.url).toContain(`originals/${friend}/`);
		expect(mem.objects.has(originalKey(friend, f.sha256))).toBe(true);
	});

	test("a download is the owner's, for a live book with a stored file only", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`d-${run}`, 100);
		await insertBook(owner, "d1", f.sha256);
		expect((await download(owner, "d1")).status).toBe(404);
		expect((await upload(owner, "d1", f)).status).toBe(200);
		expect((await download(owner, "d1")).status).toBe(200);
		expect((await download(stranger, "d1")).status).toBe(404);
		expect((await download(owner, "")).status).toBe(404);

		await db
			.update(syncBooks)
			.set({ deleted: true, content: null })
			.where(and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, "d1")));
		expect((await download(owner, "d1")).status).toBe(404);
	});

	test("an upload finished after its reservation expired is not kept", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`x-${run}`, 100);
		await insertBook(owner, "x1", f.sha256);
		const offer = (await (await reserveFor(owner, "x1", f)).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		const [part] = ((await (await parts(owner, offer.uploadId, 1)).json()) as OriginalPartsResponse)
			.parts;
		mem.put(part.url, f.bytes);
		await db
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(Date.now() - 1) })
			.where(eq(syncOriginalFiles.userId, owner));
		expect((await complete(owner, offer.uploadId)).status).toBe(404);
		expect(mem.objects.size).toBe(0);
	});

	test("the sweep drops expired reservations and aborts their uploads, and keeps the rest", async () => {
		_setOriginalStoreForTests(mem.store);
		const live = file(`l-${run}`);
		const stale = file(`o-${run}`);
		const done = file(`k-${run}`);
		await insertBook(owner, "l1", live.sha256);
		await insertBook(owner, "o1", stale.sha256);
		await insertBook(owner, "k1", done.sha256);
		await reserveFor(owner, "l1", live);
		await reserveFor(owner, "o1", stale);
		expect((await upload(owner, "k1", done)).status).toBe(200);
		await db
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(Date.now() - 1000) })
			.where(and(eq(syncOriginalFiles.userId, owner), eq(syncOriginalFiles.sha256, stale.sha256)));

		await sweepOriginals(mem.store);
		const left = await rows(owner);
		expect(left.map((r) => r.sha256).sort()).toEqual([live.sha256, done.sha256].sort());
		expect(mem.calls).toContain(`abort ${originalKey(owner, stale.sha256)}`);
		expect(mem.calls).toContain(`remove ${originalKey(owner, stale.sha256)}`);
		expect(mem.uploads.size).toBe(1);
	});

	/** A reservation with every part stored, ready to complete. */
	async function staged(bookId: string, f: ReturnType<typeof file>) {
		await insertBook(owner, bookId, f.sha256);
		const offer = (await (await reserveFor(owner, bookId, f)).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		const [part] = ((await (await parts(owner, offer.uploadId, 1)).json()) as OriginalPartsResponse)
			.parts;
		expect(mem.put(part.url, f.bytes)).toBe(true);
		return offer.uploadId;
	}

	test("a complete whose answer was lost is kept on retry from what the store holds", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`lost-${run}`, 100);
		const uploadId = await staged("lost1", f);
		const completeUpload = mem.store.completeUpload;
		mem.store.completeUpload = async (...args) => {
			await completeUpload(...args);
			throw new Error("connection reset");
		};
		await expect(complete(owner, uploadId)).rejects.toThrow("connection reset");
		mem.store.completeUpload = completeUpload;
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(true);

		expect((await complete(owner, uploadId)).status).toBe(200);
		const [row] = await rows(owner);
		expect(row.state).toBe("ready");
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(true);
	});

	test("a complete that finds neither the upload nor the object frees the reservation", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`gone-${run}`, 100);
		const uploadId = await staged("gone1", f);
		mem.uploads.clear();
		expect((await complete(owner, uploadId)).status).toBe(410);
		expect(await rows(owner)).toEqual([]);
	});

	test("a second complete waits for the first, unless the first has died", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`twice-${run}`, 100);
		const uploadId = await staged("twice1", f);
		await db
			.update(syncOriginalFiles)
			.set({ completingSince: new Date() })
			.where(eq(syncOriginalFiles.userId, owner));
		expect((await complete(owner, uploadId)).status).toBe(409);
		expect(mem.calls.filter((c) => c.startsWith("complete"))).toEqual([]);

		await db
			.update(syncOriginalFiles)
			.set({ completingSince: new Date(Date.now() - COMPLETE_CLAIM_MS - 1000) })
			.where(eq(syncOriginalFiles.userId, owner));
		expect((await complete(owner, uploadId)).status).toBe(200);
	});

	test("a complete that lost its claim never drops a file another one stored", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`late-${run}`, 100);
		const uploadId = await staged("late1", f);
		const head = mem.store.head;
		mem.store.head = async () => {
			// A call that took over the stale claim finishes first.
			await db
				.update(syncOriginalFiles)
				.set({ state: "ready", expiresAt: null, completingSince: null })
				.where(eq(syncOriginalFiles.userId, owner));
			return { bytes: 1, sha256: "AAAA-1" };
		};
		expect((await complete(owner, uploadId)).status).toBe(422);
		mem.store.head = head;
		const [row] = await rows(owner);
		expect(row.state).toBe("ready");
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(true);
	});

	test("a reservation whose store upload is still opening is not offered twice", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`open-${run}`, 100);
		await insertBook(owner, "open1", f.sha256);
		const offer = (await (await reserveFor(owner, "open1", f)).json()) as OriginalReserveResponse;
		if (offer.status !== "upload") throw new Error("expected an upload");
		await db
			.update(syncOriginalFiles)
			.set({ storeUploadId: null })
			.where(eq(syncOriginalFiles.userId, owner));
		expect((await reserveFor(owner, "open1", f)).status).toBe(409);
		expect((await parts(owner, offer.uploadId, 1)).status).toBe(404);
		expect((await complete(owner, offer.uploadId)).status).toBe(404);
	});

	test("a store that cannot open the upload leaves no reservation behind", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`fail-${run}`, 100);
		await insertBook(owner, "fail1", f.sha256);
		const used = await contentUsage(db, owner);
		mem.store.createUpload = async () => {
			throw new Error("store down");
		};
		await expect(reserveFor(owner, "fail1", f)).rejects.toThrow("store down");
		expect(await rows(owner)).toEqual([]);
		expect(await contentUsage(db, owner)).toBe(used);
	});

	const list = async (as: string) => {
		const res = await call(ListRoute, "GET", as, { query: "/list" });
		expect(res.status).toBe(200);
		return { res, body: (await res.json()) as OriginalListResponse };
	};
	const remove = (as: string, body: unknown) => call(RemoveRoute, "POST", as, { body });

	function pushTombstone(as: string, bookId: string) {
		const payload: SyncPayload = {
			books: [
				{
					bookId,
					title: `Book ${bookId}`,
					author: null,
					fileSize: 0,
					wordCount: null,
					wordPosition: 0,
					chapterStatus: "fetched",
					deleted: true,
					updatedAt: Date.now() + 60_000,
				},
			],
			settings: null,
			highlights: [],
			glossaryEntries: [],
			series: [],
			readingSessions: [],
		};
		return handlers(SyncRoute).POST({
			request: new Request("http://localhost/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			}),
			params: {},
			context: { user: { id: as } },
		});
	}

	test("Cloud storage lists the account's stored files, largest first, with the quota contentUsage has", async () => {
		_setOriginalStoreForTests(mem.store);
		const small = file(`ls-${run}`, 100);
		const big = file(`lb-${run}`, 300);
		const open = file(`lo-${run}`, 50);
		await insertBook(owner, "ls1", small.sha256);
		await insertBook(owner, "lb1", big.sha256);
		await insertBook(owner, "lo1", open.sha256);
		await upload(owner, "ls1", small);
		await upload(owner, "lb1", big);
		await reserveFor(owner, "lo1", open);

		const { res, body } = await list(owner);
		expect(res.headers.get("cache-control")).toContain("no-store");
		expect(body.files).toEqual([
			{ sha256: big.sha256, bytes: 300, title: "Book lb1", yields: false },
			{ sha256: small.sha256, bytes: 100, title: "Book ls1", yields: false },
		]);
		expect(body.usedBytes).toBe(await contentUsage(db, owner));
		expect(body.quotaBytes).toBe(contentQuotaBytes());
		expect(body.originalBytes).toBe(450);
		const text = JSON.stringify(body);
		expect(text).not.toContain("originals/");
		expect(text).not.toContain("mem://");
		expect(text).not.toMatch(/uploadId|objectKey/);

		expect((await list(stranger)).body.files).toEqual([]);
	});

	test("Stop syncing removes the account's own server copy only, never its book", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`stop-${run}`, 120);
		await insertBook(owner, "stop1", f.sha256);
		await insertBook(friend, "stop1", f.sha256);
		await upload(owner, "stop1", f);
		await upload(friend, "stop1", f);
		const used = await contentUsage(db, owner);

		expect((await remove(stranger, { sha256: f.sha256 })).status).toBe(404);
		expect((await remove(owner, { sha256: "nope" })).status).toBe(400);
		expect((await rows(owner)).length).toBe(1);

		expect((await remove(owner, { sha256: f.sha256 })).status).toBe(204);
		expect(await rows(owner)).toEqual([]);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
		expect(mem.objects.has(originalKey(friend, f.sha256))).toBe(true);
		expect(await contentUsage(db, owner)).toBe(used - 120);
		const [book] = await db
			.select()
			.from(syncBooks)
			.where(and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, "stop1")));
		expect(book).toMatchObject({ deleted: false, sourceSha256: f.sha256 });
		expect((await remove(owner, { sha256: f.sha256 })).status).toBe(404);
	});

	test("Stop syncing on an open upload aborts it", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`stopo-${run}`, 100);
		await insertBook(owner, "stopo1", f.sha256);
		await reserveFor(owner, "stopo1", f);
		expect((await remove(owner, { sha256: f.sha256 })).status).toBe(204);
		expect(mem.uploads.size).toBe(0);
		expect(await rows(owner)).toEqual([]);
	});

	test("a remove meant for a reservation drops it, and never a stored file (LESE-270.5)", async () => {
		_setOriginalStoreForTests(mem.store);
		const open = file(`pend-${run}`, 100);
		const stored = file(`pends-${run}`, 100);
		await insertBook(owner, "pend1", open.sha256);
		await insertBook(owner, "pend2", stored.sha256);
		await reserveFor(owner, "pend1", open);
		await upload(owner, "pend2", stored);

		const kept = await remove(owner, { sha256: stored.sha256, onlyPending: true });
		expect(kept.status).toBe(409);
		expect(await kept.json()).toMatchObject({ stored: true });
		expect((await list(owner)).body.files.map((x) => x.sha256)).toEqual([stored.sha256]);
		expect(mem.objects.has(originalKey(owner, stored.sha256))).toBe(true);

		expect((await remove(owner, { sha256: open.sha256, onlyPending: true })).status).toBe(204);
		expect(mem.uploads.size).toBe(0);
		expect((await rows(owner)).map((r) => r.sha256)).toEqual([stored.sha256]);
	});

	test("a store that refuses Stop syncing keeps the file listed", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`stopf-${run}`, 100);
		await insertBook(owner, "stopf1", f.sha256);
		await upload(owner, "stopf1", f);
		mem.store.remove = async () => {
			throw new Error("store down");
		};
		expect((await remove(owner, { sha256: f.sha256 })).status).toBe(502);
		expect((await list(owner)).body.files.map((x) => x.sha256)).toEqual([f.sha256]);
	});

	test("a tombstoned book's file leaves the store and the quota at once", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`tomb-${run}`, 100);
		await insertBook(owner, "70000001", f.sha256);
		await upload(owner, "70000001", f);
		const used = await contentUsage(db, owner);

		expect((await pushTombstone(owner, "70000001")).ok).toBe(true);
		await _settleOriginalReleasesForTests();
		expect(await rows(owner)).toEqual([]);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
		expect(await contentUsage(db, owner)).toBe(used - 100);
	});

	test("a file a kept book still has stays when a merged-away copy goes", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`merge-${run}`, 100);
		await insertBook(owner, "70000002", f.sha256);
		await insertBook(owner, "70000003", f.sha256);
		await upload(owner, "70000002", f);
		await db
			.update(syncBooks)
			.set({ mergedInto: "70000002" })
			.where(and(eq(syncBooks.userId, owner), eq(syncBooks.bookId, "70000003")));

		expect((await pushTombstone(owner, "70000003")).ok).toBe(true);
		await _settleOriginalReleasesForTests();
		expect((await rows(owner)).map((r) => r.state)).toEqual(["ready"]);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(true);
		await sweepOriginals(mem.store);
		expect((await rows(owner)).length).toBe(1);

		expect((await pushTombstone(owner, "70000002")).ok).toBe(true);
		await _settleOriginalReleasesForTests();
		expect(await rows(owner)).toEqual([]);
	});

	test("an unreferenced file the store refused to remove is counted no more and swept later", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`retry-${run}`, 100);
		await insertBook(owner, "70000004", f.sha256);
		await upload(owner, "70000004", f);
		const used = await contentUsage(db, owner);
		const removeObject = mem.store.remove;
		mem.store.remove = async () => {
			throw new Error("store down");
		};

		expect((await pushTombstone(owner, "70000004")).ok).toBe(true);
		await _settleOriginalReleasesForTests();
		expect((await rows(owner)).length).toBe(1);
		expect(await contentUsage(db, owner)).toBe(used - 100);
		expect((await list(owner)).body.files).toEqual([]);

		mem.store.remove = removeObject;
		await sweepOriginals(mem.store);
		expect(await rows(owner)).toEqual([]);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
	});

	test("Clear cloud data removes the account's files and no one else's", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`wipe-${run}`, 100);
		await insertBook(owner, "wipe1", f.sha256);
		await insertBook(friend, "wipe1", f.sha256);
		await upload(owner, "wipe1", f);
		await upload(friend, "wipe1", f);

		await clearUserCloudData(owner);
		await _settleOriginalReleasesForTests();
		expect(await rows(owner)).toEqual([]);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
		expect((await rows(friend)).length).toBe(1);
		expect(mem.objects.has(originalKey(friend, f.sha256))).toBe(true);
	});

	test("an account delete removes its files", async () => {
		_setOriginalStoreForTests(mem.store);
		const leaving = `test-orig-d-${run}`;
		await db
			.insert(user)
			.values({ id: leaving, name: "Leaving", email: `${leaving}@example.test` });
		const f = file(`del-${run}`, 100);
		await insertBook(leaving, "del1", f.sha256);
		await upload(leaving, "del1", f);
		expect((await rows(leaving)).length).toBe(1);

		try {
			await deleteUserAccount(leaving);
			await _settleOriginalReleasesForTests();
			expect(await rows(leaving)).toEqual([]);
			expect(mem.objects.has(originalKey(leaving, f.sha256))).toBe(false);
		} finally {
			await db.delete(syncOriginalFiles).where(eq(syncOriginalFiles.userId, leaving));
			await db.delete(syncBooks).where(eq(syncBooks.userId, leaving));
			await db.delete(user).where(eq(user.id, leaving));
		}
	});

	test("a push never waits on the store, and no upload starts on a key while it is removed", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`slow-${run}`, 100);
		await insertBook(owner, "70000005", f.sha256);
		await upload(owner, "70000005", f);
		const removeObject = mem.store.remove;
		let storeAnswers = () => {};
		mem.store.remove = (key) =>
			new Promise<void>((resolve) => {
				storeAnswers = resolve;
			}).then(() => removeObject(key));

		expect((await pushTombstone(owner, "70000005")).ok).toBe(true);
		await vi.waitFor(async () => expect((await rows(owner))[0]?.removingSince).not.toBeNull());
		await insertBook(owner, "70000006", f.sha256);
		expect((await reserveFor(owner, "70000006", f)).status).toBe(409);

		storeAnswers();
		await _settleOriginalReleasesForTests();
		expect(await rows(owner)).toEqual([]);
		expect(mem.objects.has(originalKey(owner, f.sha256))).toBe(false);
	});

	const claimRemoval = (userId: string, since: Date) =>
		db
			.update(syncOriginalFiles)
			.set({ removingSince: since })
			.where(eq(syncOriginalFiles.userId, userId));
	const staleClaim = () => new Date(Date.now() - REMOVE_CLAIM_MS - 60_000);

	test("tombstones that arrive during a release run one more pass, never a second one at once", async () => {
		_setOriginalStoreForTests(mem.store);
		const a = file(`coa-${run}`, 100);
		const b = file(`cob-${run}`, 100);
		await insertBook(owner, "70000007", a.sha256);
		await insertBook(owner, "70000008", b.sha256);
		await upload(owner, "70000007", a);
		await upload(owner, "70000008", b);
		const removeObject = mem.store.remove;
		let storeAnswers = () => {};
		const removed: string[] = [];
		mem.store.remove = (key) => {
			removed.push(key);
			if (removed.length > 1) return removeObject(key);
			return new Promise<void>((resolve) => {
				storeAnswers = resolve;
			}).then(() => removeObject(key));
		};

		expect((await pushTombstone(owner, "70000007")).ok).toBe(true);
		await vi.waitFor(() => expect(removed).toEqual([originalKey(owner, a.sha256)]));
		expect((await pushTombstone(owner, "70000008")).ok).toBe(true);
		expect((await pushTombstone(owner, "70000008")).ok).toBe(true);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(removed).toEqual([originalKey(owner, a.sha256)]);

		storeAnswers();
		await _settleOriginalReleasesForTests();
		expect(removed).toEqual([originalKey(owner, a.sha256), originalKey(owner, b.sha256)]);
		expect(await rows(owner)).toEqual([]);
	});

	test("a stored file whose removal died is uploaded again, not answered as had", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`died-${run}`, 100);
		await insertBook(owner, "died1", f.sha256);
		await upload(owner, "died1", f);
		await claimRemoval(owner, staleClaim());
		mem.objects.delete(originalKey(owner, f.sha256));

		const offer = (await (await reserveFor(owner, "died1", f)).json()) as OriginalReserveResponse;
		expect(offer.status).toBe("upload");
		const [row] = await rows(owner);
		expect(row).toMatchObject({ state: "pending", removingSince: null });
	});

	test("Stop syncing while another removal holds the file answers 409 and keeps the row", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`held-${run}`, 100);
		await insertBook(owner, "held1", f.sha256);
		await upload(owner, "held1", f);
		await claimRemoval(owner, new Date());

		expect((await remove(owner, { sha256: f.sha256 })).status).toBe(409);
		expect((await rows(owner)).length).toBe(1);
		expect(mem.calls).not.toContain(`remove ${originalKey(owner, f.sha256)}`);
	});

	test("the sweep leaves an expired reservation alone while a removal holds it", async () => {
		_setOriginalStoreForTests(mem.store);
		const f = file(`swh-${run}`, 100);
		await insertBook(owner, "swh1", f.sha256);
		await reserveFor(owner, "swh1", f);
		await db
			.update(syncOriginalFiles)
			.set({ expiresAt: new Date(Date.now() - 1000), removingSince: new Date() })
			.where(eq(syncOriginalFiles.userId, owner));

		await sweepOriginals(mem.store);
		expect((await rows(owner)).length).toBe(1);
		expect(mem.calls.filter((c) => c.startsWith("abort") || c.startsWith("remove"))).toEqual([]);

		await claimRemoval(owner, staleClaim());
		await sweepOriginals(mem.store);
		expect(await rows(owner)).toEqual([]);
	});

	describe("text books' originals give way first (LESE-397.6)", () => {
		const insertPageBook = (bookId: string, sha256: string) =>
			insertBook(owner, bookId, sha256, false, "page");
		/** Uploads text books' files unasked, each finished a minute after the one before. */
		async function uploadText(...books: [string, ReturnType<typeof file>][]) {
			let at = Date.now() - 60 * 60_000;
			for (const [bookId, f] of books) {
				await insertBook(owner, bookId, f.sha256);
				expect((await upload(owner, bookId, f, true)).status).toBe(200);
				at += 60_000;
				await db
					.update(syncOriginalFiles)
					.set({ finishedAt: new Date(at) })
					.where(and(eq(syncOriginalFiles.userId, owner), eq(syncOriginalFiles.sha256, f.sha256)));
			}
		}
		const stateOf = async (f: ReturnType<typeof file>) =>
			(await rows(owner)).find((r) => r.sha256 === f.sha256)?.state ?? null;

		test("a page book's file frees text books' originals, oldest first, only as many as it needs", async () => {
			_setOriginalStoreForTests(mem.store);
			const older = file(`ev-o-${run}`, 300);
			const newer = file(`ev-n-${run}`, 300);
			const page = file(`ev-p-${run}`, 400);
			await uploadText(["evo", older], ["evn", newer]);
			await insertPageBook("evp", page.sha256);
			const used = await contentUsage(db, owner);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 200));

			expect((await upload(owner, "evp", page)).status).toBe(200);
			expect(await stateOf(older)).toBe("pending");
			expect(await stateOf(newer)).toBe("ready");
			expect(await stateOf(page)).toBe("ready");
			expect(await contentUsage(db, owner)).toBe(used + 400 - 300);
			expect((await download(owner, "evo")).status).toBe(404);
			expect((await list(owner)).body.files.map((f) => f.sha256)).not.toContain(older.sha256);

			await sweepOriginals(mem.store);
			expect(await stateOf(older)).toBeNull();
			expect(mem.objects.has(originalKey(owner, older.sha256))).toBe(false);
			expect(mem.objects.has(originalKey(owner, newer.sha256))).toBe(true);
		});

		test("a text book's original never pushes another out: it is refused instead", async () => {
			_setOriginalStoreForTests(mem.store);
			const kept = file(`ev-k-${run}`, 300);
			const late = file(`ev-l-${run}`, 300);
			await uploadText(["evk", kept]);
			await insertBook(owner, "evl", late.sha256);
			const used = await contentUsage(db, owner);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 200));

			expect((await reserveFor(owner, "evl", late, true)).status).toBe(413);
			expect(await stateOf(kept)).toBe("ready");
			expect(await contentUsage(db, owner)).toBe(used);
		});

		test("nothing is freed for a page book's file that would not fit even then", async () => {
			_setOriginalStoreForTests(mem.store);
			const text = file(`ev-t-${run}`, 100);
			const page = file(`ev-b-${run}`, 1000);
			await uploadText(["evt", text]);
			await insertPageBook("evb", page.sha256);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String((await contentUsage(db, owner)) + 500));

			expect((await reserveFor(owner, "evb", page)).status).toBe(413);
			expect(await stateOf(text)).toBe("ready");
		});

		test("a page book's file shared with a text book keeps full priority", async () => {
			_setOriginalStoreForTests(mem.store);
			const shared = file(`ev-s-${run}`, 300);
			const page = file(`ev-q-${run}`, 300);
			await uploadText(["evs", shared]);
			await insertPageBook("evs2", shared.sha256);
			await insertPageBook("evq", page.sha256);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String((await contentUsage(db, owner)) + 100));

			expect((await reserveFor(owner, "evq", page)).status).toBe(413);
			expect(await stateOf(shared)).toBe("ready");
		});

		test("a push's text makes room by freeing text books' originals; a push that fits frees none", async () => {
			_setOriginalStoreForTests(mem.store);
			const text = file(`ev-x-${run}`, 300);
			await uploadText(["evx", text]);
			const used = await contentUsage(db, owner);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String(used + 150));
			const pushText = (bookId: string, content: string) =>
				db.transaction(async (tx) => {
					await lockContentQuota(tx, owner);
					const book = { bookId, title: bookId, content, deleted: false } as SyncBook;
					return fitPushToContentQuota(tx, owner, [book]);
				});

			expect((await pushText("evx-small", "s".repeat(100))).rejected.size).toBe(0);
			expect(await stateOf(text)).toBe("ready");

			const big = await pushText("evx-big", "b".repeat(200));
			expect(big.rejected.size).toBe(0);
			expect(big.quota.usedBytes).toBe(used + 200 - 300);
			expect(await stateOf(text)).toBe("pending");

			const tooBig = await pushText("evx-huge", "h".repeat(10_000));
			expect([...tooBig.rejected.keys()]).toEqual(["evx-huge"]);
		});

		test("Remove all drops every text book's original and lists what they took", async () => {
			_setOriginalStoreForTests(mem.store);
			const a = file(`ra-a-${run}`, 100);
			const b = file(`ra-b-${run}`, 200);
			const page = file(`ra-p-${run}`, 300);
			await uploadText(["raa", a], ["rab", b]);
			await insertPageBook("rap", page.sha256);
			await upload(owner, "rap", page);
			const before = (await list(owner)).body;
			expect(before).toMatchObject({ originalBytes: 600, textOriginalBytes: 300 });
			expect(Object.fromEntries(before.files.map((f) => [f.sha256, f.yields]))).toEqual({
				[a.sha256]: true,
				[b.sha256]: true,
				[page.sha256]: false,
			});

			expect((await remove(owner, { allTextBooks: true })).status).toBe(204);
			const { body } = await list(owner);
			expect(body).toMatchObject({ originalBytes: 300, textOriginalBytes: 0 });
			expect(body.files.map((f) => f.sha256)).toEqual([page.sha256]);
			await sweepOriginals(mem.store);
			expect((await rows(owner)).map((r) => r.sha256)).toEqual([page.sha256]);
			expect(mem.objects.has(originalKey(owner, a.sha256))).toBe(false);

			expect((await remove(owner, { allTextBooks: false })).status).toBe(400);
		});

		test("a text book's original the user asked for keeps full priority, even one first sent unasked", async () => {
			_setOriginalStoreForTests(mem.store);
			const asked = file(`as-a-${run}`, 300);
			const claimed = file(`as-c-${run}`, 300);
			const page = file(`as-p-${run}`, 300);
			await insertBook(owner, "asa", asked.sha256);
			expect((await upload(owner, "asa", asked)).status).toBe(200);
			await uploadText(["asc", claimed]);
			expect((await reserveFor(owner, "asc", claimed)).status).toBe(200);
			await insertPageBook("asp", page.sha256);
			vi.stubEnv("SYNC_CONTENT_QUOTA_BYTES", String((await contentUsage(db, owner)) + 100));

			expect((await list(owner)).body).toMatchObject({ textOriginalBytes: 0 });
			expect((await reserveFor(owner, "asp", page)).status).toBe(413);
			expect((await remove(owner, { allTextBooks: true })).status).toBe(204);
			expect(await stateOf(asked)).toBe("ready");
			expect(await stateOf(claimed)).toBe("ready");
		});

		test("a freed original whose object the store fails to delete is kept for the next sweep", async () => {
			_setOriginalStoreForTests(mem.store);
			const text = file(`sf-t-${run}`, 100);
			await uploadText(["sft", text]);
			expect((await remove(owner, { allTextBooks: true })).status).toBe(204);
			const remove_ = mem.store.remove;
			mem.store.remove = async () => {
				throw new Error("store down");
			};
			try {
				await sweepOriginals(mem.store);
			} finally {
				mem.store.remove = remove_;
			}
			expect(await stateOf(text)).toBe("pending");

			await sweepOriginals(mem.store);
			expect(await stateOf(text)).toBeNull();
			expect(mem.objects.has(originalKey(owner, text.sha256))).toBe(false);
		});
	});
});
