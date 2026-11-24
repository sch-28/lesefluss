// @vitest-environment node
import { createHash } from "node:crypto";
import { BLOB_STORE_NOT_CONFIGURED } from "@lesefluss/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OriginalsBackend } from "../../originals/paths";

const prefs = vi.hoisted(() => new Map<string, string>());
vi.mock("@capacitor/preferences", () => ({
	Preferences: {
		get: async ({ key }: { key: string }) => ({ value: prefs.get(key) ?? null }),
		set: async ({ key, value }: { key: string; value: string }) => {
			prefs.set(key, value);
		},
		remove: async ({ key }: { key: string }) => {
			prefs.delete(key);
		},
	},
}));

const state = vi.hoisted(() => ({
	rows: [] as { bookId: string; sha256: string; mime: string; styled?: boolean }[],
	added: [] as unknown[],
	synced: new Set<string>(),
	server: [] as { path: string; body: unknown }[],
	respond: (_path: string, _body: unknown): unknown => ({}),
}));

vi.mock("../session", () => ({ isSyncReady: async () => true }));
const invalidated = vi.hoisted(() => [] as unknown[]);
vi.mock("../../query-client", () => ({
	queryClient: { invalidateQueries: async (filter: unknown) => void invalidated.push(filter) },
}));
vi.mock("../server-content-cache", () => ({ getServerContentIds: async () => state.synced }));
vi.mock("../../db/queries", () => ({
	queries: {
		getLiveBookBlobs: async () => state.rows,
		addBookBlob: async (row: unknown) => {
			state.added.push(row);
			return true;
		},
	},
}));
vi.mock("../../authed-fetch", () => {
	class AuthedFetchError extends Error {
		constructor(
			readonly status: number,
			readonly text: string,
			readonly body: unknown,
		) {
			super(`Request failed (${status})`);
		}
	}
	return {
		AuthedFetchError,
		authedFetch: async (path: string, options?: { body?: string }) => {
			const body = options?.body ? JSON.parse(options.body) : undefined;
			state.server.push({ path, body });
			const answer = state.respond(path, body);
			if (answer instanceof AuthedFetchError) throw answer;
			return new Response(JSON.stringify(answer));
		},
	};
});

const { AuthedFetchError } = await import("../../authed-fetch");
const { clearUploadedBlobs, downloadBookBlob, scheduleBlobUpload } = await import("../blobs");

function png(salt: string): ArrayBuffer {
	const head = Buffer.alloc(24);
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
	head.write("IHDR", 12, "ascii");
	head.writeUInt32BE(8, 16);
	head.writeUInt32BE(6, 20);
	const bytes = Buffer.concat([head, Buffer.from(salt)]);
	return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
const sha = (bytes: ArrayBuffer) => createHash("sha256").update(Buffer.from(bytes)).digest("hex");

const files = new Map<string, ArrayBuffer>();
const store: OriginalsBackend = {
	has: async (name) => files.has(name),
	write: async (name, bytes) => {
		files.set(name, bytes);
	},
	read: async (name) => {
		const file = files.get(name);
		if (!file) throw new Error("missing");
		return file;
	},
	remove: async (name) => {
		files.delete(name);
	},
	list: async () => [],
};

const puts: { url: string; bytes: number }[] = [];
const remote = new Map<string, ArrayBuffer>();
vi.stubGlobal("fetch", async (url: string, init?: { method?: string; body?: ArrayBuffer }) => {
	if (init?.method === "PUT") {
		puts.push({ url, bytes: init.body?.byteLength ?? 0 });
		return new Response(null, { status: 200 });
	}
	const bytes = remote.get(url);
	return bytes ? new Response(bytes) : new Response(null, { status: 404 });
});

async function settle() {
	scheduleBlobUpload(store);
	for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
}

beforeEach(async () => {
	await clearUploadedBlobs();
	state.rows = [];
	state.added = [];
	state.synced = new Set();
	state.server = [];
	invalidated.length = 0;
	files.clear();
	puts.length = 0;
	remote.clear();
});

describe("image upload after a push", () => {
	it("prepares, PUTs and finalizes each image of a synced book once", async () => {
		const a = png("a");
		files.set(sha(a), a);
		state.rows = [
			{ bookId: "b1", sha256: sha(a), mime: "image/png" },
			{ bookId: "b2", sha256: sha(a), mime: "image/png" },
		];
		state.synced = new Set(["b1", "b2"]);
		state.respond = (path) =>
			path.endsWith("/prepare")
				? {
						status: "upload",
						uploadId: "u1",
						url: "https://store/put",
						headers: { "Content-Type": "image/png" },
					}
				: { status: "stored" };
		await settle();
		expect(state.server.map((c) => c.path)).toEqual([
			"/api/sync/blobs/prepare",
			"/api/sync/blobs/finalize",
		]);
		expect(state.server[0].body).toEqual({
			sha256: sha(a),
			bytes: a.byteLength,
			mime: "image/png",
		});
		expect(puts).toEqual([{ url: "https://store/put", bytes: a.byteLength }]);

		state.server = [];
		await settle();
		expect(state.server).toHaveLength(0);

		// A day on, the server is asked again, in case it let the image go.
		const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 24 * 60 * 60 * 1000);
		state.respond = () => ({ status: "have" });
		await settle();
		now.mockRestore();
		expect(state.server.map((c) => c.path)).toEqual(["/api/sync/blobs/prepare"]);
	});

	it("leaves out books the server holds no content of, and types that do not sync", async () => {
		const a = png("b");
		files.set(sha(a), a);
		state.rows = [
			{ bookId: "local", sha256: sha(a), mime: "image/png" },
			{ bookId: "synced", sha256: "c".repeat(64), mime: "image/svg+xml" },
		];
		state.synced = new Set(["synced"]);
		await settle();
		expect(state.server).toHaveLength(0);
	});

	it("sends the type the bytes declare, not the recorded one", async () => {
		const a = png("c");
		files.set(sha(a), a);
		state.rows = [{ bookId: "b1", sha256: sha(a), mime: "image/jpeg" }];
		state.synced = new Set(["b1"]);
		state.respond = () => ({ status: "have" });
		await settle();
		expect(state.server[0].body).toMatchObject({ mime: "image/png" });
	});

	it("stops at a full account and offers the image again on the next push", async () => {
		const [a, b] = [png("d"), png("e")];
		files.set(sha(a), a);
		files.set(sha(b), b);
		state.rows = [
			{ bookId: "b1", sha256: sha(a), mime: "image/png" },
			{ bookId: "b1", sha256: sha(b), mime: "image/png" },
		];
		state.synced = new Set(["b1"]);
		state.respond = () => new AuthedFetchError(413, "", { code: "content_quota_exceeded" });
		await settle();
		expect(state.server).toHaveLength(1);
		state.server = [];
		await settle();
		expect(state.server).toHaveLength(1);
	});

	it("does not try again this session once the server says it has no image store", async () => {
		const a = png("f");
		files.set(sha(a), a);
		state.rows = [{ bookId: "b1", sha256: sha(a), mime: "image/png" }];
		state.synced = new Set(["b1"]);
		state.respond = () => new AuthedFetchError(503, "", { code: BLOB_STORE_NOT_CONFIGURED });
		await settle();
		await settle();
		expect(state.server).toHaveLength(1);
		expect(await downloadBookBlob("b1", sha(a), store)).toBeNull();
		expect(state.server).toHaveLength(1);
	});
});

describe("legacy images the server refuses", () => {
	/** A fresh app start: the module's session state is gone, Preferences stay. */
	async function launch() {
		vi.resetModules();
		const fresh = await import("../blobs");
		fresh.scheduleBlobUpload(store);
		for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0));
	}
	const prepares = () => state.server.filter((c) => c.path.endsWith("/prepare")).length;

	function seedLegacyBook(count: number, styled: boolean) {
		state.rows = Array.from({ length: count }, (_, i) => {
			const bytes = png(`legacy-${i}`);
			files.set(sha(bytes), bytes);
			return { bookId: "legacy", sha256: sha(bytes), mime: "image/png", styled };
		});
		state.synced = new Set(["legacy"]);
		state.respond = () => new AuthedFetchError(404, "", { error: "Not found" });
	}

	it("offers them once, not again on every launch", async () => {
		seedLegacyBook(30, false);
		await launch();
		expect(prepares()).toBe(30);
		state.server = [];
		await launch();
		expect(prepares()).toBe(0);
	});

	it("offers them again a week later, or once their book carries markup", async () => {
		seedLegacyBook(3, false);
		await launch();
		state.server = [];

		const start = Date.now();
		const now = vi.spyOn(Date, "now").mockReturnValue(start + 6 * 24 * 60 * 60 * 1000);
		await launch();
		expect(prepares()).toBe(0);
		now.mockReturnValue(start + 7 * 24 * 60 * 60 * 1000);
		await launch();
		expect(prepares()).toBe(3);
		now.mockRestore();

		state.server = [];
		state.rows = state.rows.map((row) => ({ ...row, styled: true }));
		state.respond = () => ({ status: "have" });
		await launch();
		expect(prepares()).toBe(3);
	});

	it("keeps offering the images of a book with markup on every launch", async () => {
		seedLegacyBook(2, true);
		await launch();
		state.server = [];
		await launch();
		expect(prepares()).toBe(2);
	});
});

describe("image download on first read", () => {
	it("fetches, verifies and records an image this device lacks", async () => {
		const a = png("g");
		remote.set("https://store/get", a);
		state.respond = () => ({
			url: "https://store/get",
			mime: "image/png",
			bytes: a.byteLength,
			width: 8,
			height: 6,
		});
		const got = await downloadBookBlob("b1", sha(a), store);
		expect(got?.row).toMatchObject({ bookId: "b1", sha256: sha(a), width: 8, height: 6 });
		expect(files.has(sha(a))).toBe(true);
		expect(state.added).toHaveLength(1);
		expect(invalidated).toEqual([{ queryKey: ["books", "b1", "images"] }]);
	});

	it("drops bytes that do not hash to the key", async () => {
		remote.set("https://store/get", png("other"));
		state.respond = () => ({
			url: "https://store/get",
			mime: "image/png",
			bytes: 30,
			width: 8,
			height: 6,
		});
		expect(await downloadBookBlob("b1", sha(png("h")), store)).toBeNull();
		expect(files.size).toBe(0);
		expect(state.added).toHaveLength(0);
	});

	it("asks again for an image the server refused only after a while", async () => {
		state.respond = () => new AuthedFetchError(404, "", { error: "Not found" });
		const key = "a".repeat(64);
		const start = Date.now();
		const now = vi.spyOn(Date, "now").mockReturnValue(start);
		expect(await downloadBookBlob("b1", key, store)).toBeNull();
		expect(await downloadBookBlob("b2", key, store)).toBeNull();
		expect(state.server).toHaveLength(1);
		now.mockReturnValue(start + 5 * 60 * 1000);
		expect(await downloadBookBlob("b1", key, store)).toBeNull();
		expect(state.server).toHaveLength(2);
		now.mockRestore();
	});
});
