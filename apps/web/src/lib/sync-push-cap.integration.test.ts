// @vitest-environment node
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { db } from "~/db";
import { user } from "~/db/auth-schema";
import { syncBooks } from "~/db/schema";
import { Route as SyncRoute } from "~/routes/api/sync";

vi.mock("~/lib/mailer", () => ({ sendMail: vi.fn(async () => {}) }));
vi.mock("~/lib/session-middleware", () => ({ requireAuth: {} }));
vi.mock("~/lib/rate-limit", () => ({ checkLimit: () => ({ ok: true }) }));

const hasDb = Boolean(process.env.DATABASE_URL);

type Handler = (ctx: { request: Request; context: { user: { id: string } } }) => Promise<Response>;
const { POST } = (SyncRoute.options.server as unknown as { handlers: Record<string, Handler> })
	.handlers;

const CAP = 2_000;
const userId = `test-push-cap-${randomUUID().slice(0, 8)}`;

function pushBody(content: string): string {
	return JSON.stringify({
		books: [
			{
				bookId: "ab392001",
				title: "Cap",
				author: null,
				fileSize: content.length,
				wordCount: 1,
				wordPosition: 0,
				content,
				chapterStatus: "fetched",
				deleted: false,
				updatedAt: 1_000,
			},
		],
		settings: null,
		series: [],
		readingSessions: [],
	});
}

function post(body: BodyInit, headers: Record<string, string> = {}) {
	return POST({
		request: new Request("https://lesefluss.test/api/sync", {
			method: "POST",
			headers: { "Content-Type": "application/json", ...headers },
			body,
		}),
		context: { user: { id: userId } },
	});
}

/** A body sent in chunks with no content-length, as a streaming client would. */
function streamOf(text: string): ReadableStream<Uint8Array> {
	const bytes = new TextEncoder().encode(text);
	let offset = 0;
	return new ReadableStream({
		pull(controller) {
			if (offset >= bytes.length) return controller.close();
			controller.enqueue(bytes.slice(offset, offset + 256));
			offset += 256;
		},
	});
}

describe("the push byte cap (LESE-392)", () => {
	beforeAll(async () => {
		vi.stubEnv("SYNC_PUSH_MAX_BYTES", String(CAP));
		vi.stubEnv("ORIGIN_KEY_SECRET", "test");
		if (hasDb)
			await db.insert(user).values({ id: userId, name: "Cap", email: `${userId}@example.test` });
	});
	afterAll(async () => {
		vi.unstubAllEnvs();
		if (hasDb) await db.delete(user).where(eq(user.id, userId));
	});

	test("refuses a body whose declared length is over the cap, before reading it", async () => {
		const res = await post(pushBody("small"), { "content-length": String(CAP + 500) });
		expect(res.status).toBe(413);
	});

	test("refuses a streamed body once it passes the cap, whatever the header said", async () => {
		const res = await POST({
			request: new Request("https://lesefluss.test/api/sync", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: streamOf(pushBody("x".repeat(CAP))),
				duplex: "half",
			} as RequestInit),
			context: { user: { id: userId } },
		});
		expect(res.status).toBe(413);
	});

	test("answers a body that is not JSON with 400", async () => {
		expect((await post("{not json")).status).toBe(400);
	});

	describe.skipIf(!hasDb)("under the cap", () => {
		afterEach(async () => {
			await db.delete(syncBooks).where(eq(syncBooks.userId, userId));
		});

		test("takes a push under the cap as before", async () => {
			const res = await post(pushBody("one two three"));
			expect(res.status).toBeLessThan(300);
			const rows = await db.select().from(syncBooks).where(eq(syncBooks.userId, userId));
			expect(rows.map((r) => r.bookId)).toEqual(["ab392001"]);
		});
	});
});
