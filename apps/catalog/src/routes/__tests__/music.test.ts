import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HttpBindings } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadMusicLibrary } from "../../lib/music-library.js";
import { createRateLimit } from "../../middleware/rate-limit.js";
import { createMusicRoute } from "../music.js";

const PIECE = Buffer.from("ID3 a tiny piece");
const OTHER = Buffer.from("ID3 another piece");
const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");
const SHIPPED = fileURLToPath(new URL("../../../music/", import.meta.url));
const ORIGINS = ["https://reader.example", "https://localhost", "tauri://localhost"];

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "music-"));
	await writeFile(join(dir, `${sha256(PIECE)}.mp3`), PIECE);
	await writeFile(join(dir, `${sha256(OTHER)}.mp3`), OTHER);
	await writeFile(join(dir, "README.md"), "not a piece");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

/** The route in front of an allowlist CORS and a shared limit, as index.ts mounts it. */
async function service(logError = vi.fn(), library = dir) {
	const app = new Hono<{ Bindings: HttpBindings }>();
	app.route("/music", createMusicRoute(await loadMusicLibrary(library, logError)));
	app.use("*", cors({ origin: "https://allowed.example" }));
	app.use("*", createRateLimit({ capacity: 60, windowMs: 60_000 }));
	app.get("/search", (c) => c.text("found"));
	const ask =
		(method: string) =>
		(path: string, headers: Record<string, string> = {}, socket = "10.0.0.1") =>
			app.request(path, { method, headers }, { incoming: { socket: { remoteAddress: socket } } });
	return { get: ask("GET"), head: ask("HEAD"), logError };
}

describe("the deployed service", () => {
	// index.ts starts the server and its database on import, so its text is all a unit test has.
	it("mounts the route before the app-wide CORS and limit, and ships its files", async () => {
		const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");
		const index = await read("../../index.ts");
		const mount = index.indexOf('app.route("/music", createMusicRoute(');
		const shared = [...index.matchAll(/app\.use\(\s*"\*"/g)].map((match) => match.index);
		expect(mount).toBeGreaterThan(0);
		expect(shared).toHaveLength(2);
		expect(Math.min(...shared)).toBeGreaterThan(mount);
		expect(index).toContain('new URL("../music/", import.meta.url)');
		expect(await read("../../../Dockerfile")).toContain(
			"COPY --from=build /app/apps/catalog/music ./apps/catalog/music",
		);
	});

	it("lists every piece of the repo that is not withdrawn and serves each under its own hash", async () => {
		const { get, logError } = await service(vi.fn(), SHIPPED);
		const index = (await (await get("/music/index.json")).json()) as { files: string[] };
		const withdrawn: { id: string; files: string[] }[] = JSON.parse(
			await readFile(join(SHIPPED, "withdrawn.json"), "utf8"),
		);
		const gone = withdrawn.flatMap(({ files }) => files);
		const there = (await readdir(SHIPPED))
			.filter((name) => name.endsWith(".mp3"))
			.map((name) => name.slice(0, -".mp3".length));
		expect(there.length).toBeGreaterThan(0);
		expect(index).toEqual({
			files: there.filter((file) => !gone.includes(file)).sort(),
			withdrawn: withdrawn.map(({ id }) => id),
		});
		for (const file of index.files) {
			const res = await get(`/music/${file}.mp3`);
			expect(sha256(Buffer.from(await res.arrayBuffer()))).toBe(file);
		}
		expect(logError).not.toHaveBeenCalled();
	});
});

describe("GET /music/:file", () => {
	it("serves a piece to any origin, to be kept forever", async () => {
		const { get } = await service();
		for (const Origin of ORIGINS) {
			const res = await get(`/music/${sha256(PIECE)}.mp3`, { Origin });
			expect(res.status).toBe(200);
			expect(res.headers.get("access-control-allow-origin")).toBe("*");
			expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
			expect(res.headers.get("content-type")).toBe("audio/mpeg");
			expect(res.headers.get("content-length")).toBe(String(PIECE.length));
			expect(Buffer.from(await res.arrayBuffer())).toEqual(PIECE);
		}
		const other = await get("/search", { Origin: ORIGINS[0] as string });
		expect(other.headers.get("access-control-allow-origin")).not.toBe("*");
	});

	it("answers 404 to anything but the hash of a checked file", async () => {
		const { get } = await service();
		const hash = sha256(PIECE);
		for (const file of [
			`${"0".repeat(64)}.mp3`,
			hash,
			`${hash.toUpperCase()}.mp3`,
			`${hash}.mp3.bak`,
			`${hash}.mp3%0A`,
			"README.md",
			"withdrawn.json",
			"..%2Fpackage.json",
			"%2e%2e%2f%2e%2e%2fetc%2fpasswd",
			`..%2Fmusic%2F${hash}.mp3`,
		]) {
			const res = await get(`/music/${file}`);
			expect(res.status, file).toBe(404);
			expect(res.headers.get("cache-control"), file).toBe("no-store");
		}
	});

	it("logs a file that is not what its name says, and does not serve it", async () => {
		const wrong = "a".repeat(64);
		await writeFile(join(dir, `${wrong}.mp3`), PIECE);
		await writeFile(join(dir, "clair.mp3"), PIECE);
		const { get, logError } = await service();
		expect(logError.mock.calls.map(([message]) => message)).toEqual([
			expect.stringContaining(`${wrong}.mp3`),
			expect.stringContaining("clair.mp3"),
		]);
		expect((await get(`/music/${wrong}.mp3`)).status).toBe(404);
		expect(await (await get("/music/index.json")).json()).toEqual({
			files: [sha256(PIECE), sha256(OTHER)].sort(),
			withdrawn: [],
		});
	});
});

describe("GET /music/index.json", () => {
	it("lists the pieces and is not cached", async () => {
		const res = await (await service()).get("/music/index.json");
		expect(res.headers.get("cache-control")).toBe("no-store");
		expect(await res.json()).toEqual({
			files: [sha256(PIECE), sha256(OTHER)].sort(),
			withdrawn: [],
		});
	});

	it("is empty without files or without the directory", async () => {
		for (const name of [sha256(PIECE), sha256(OTHER)]) await rm(join(dir, `${name}.mp3`));
		const empty = { files: [], withdrawn: [] };
		const { get, logError } = await service();
		expect(await (await get("/music/index.json")).json()).toEqual(empty);
		await rm(dir, { recursive: true });
		const res = await (await service(logError)).get("/music/index.json");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(empty);
		expect(logError).not.toHaveBeenCalled();
	});

	it("names a withdrawn piece, whose file is gone", async () => {
		await writeFile(
			join(dir, "withdrawn.json"),
			JSON.stringify([{ id: "clair-de-lune", files: [sha256(PIECE)] }]),
		);
		const { get } = await service();
		expect((await get(`/music/${sha256(PIECE)}.mp3`)).status).toBe(404);
		expect(await (await get("/music/index.json")).json()).toEqual({
			files: [sha256(OTHER)],
			withdrawn: ["clair-de-lune"],
		});
	});

	it("serves nothing when withdrawn.json cannot be read", async () => {
		for (const text of ["{", '[{ "id": "clair-de-lune" }]', '[{ "id": "x", "files": ["x"] }]']) {
			await writeFile(join(dir, "withdrawn.json"), text);
			const { get, logError } = await service();
			expect(logError).toHaveBeenCalledOnce();
			expect((await get(`/music/${sha256(PIECE)}.mp3`)).status).toBe(404);
		}
	});
});

describe("music rate limit", () => {
	it("holds one address to 30 a minute however it forges x-forwarded-for", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const { get } = await service();
			const ask = (i: number) =>
				get("/music/index.json", { "x-forwarded-for": `198.51.100.${i}, 203.0.113.7` });
			for (let i = 0; i < 30; i++) expect((await ask(i)).status).toBe(200);
			expect((await ask(30)).status).toBe(429);

			const others = { "x-forwarded-for": "203.0.113.8" };
			expect((await get("/music/index.json", others)).status).toBe(200);
			for (let i = 0; i < 60; i++) {
				const res = await get("/search", { "x-forwarded-for": "203.0.113.7" });
				expect(res.status).toBe(200);
			}
			vi.advanceTimersByTime(2_000);
			expect((await ask(31)).status).toBe(200);
		} finally {
			vi.useRealTimers();
		}
	});

	it("counts an IPv6 /64 as one address, and the socket without a proxy", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			const { get } = await service();
			for (let i = 0; i < 30; i++) {
				const headers = { "x-forwarded-for": `2001:db8:1:2::${i + 1}` };
				expect((await get("/music/index.json", headers)).status).toBe(200);
				expect((await get("/music/index.json", {}, "192.0.2.1")).status).toBe(200);
			}
			const sameNet = { "x-forwarded-for": "2001:db8:1:2:ffff::1" };
			expect((await get("/music/index.json", sameNet)).status).toBe(429);
			const invalid = { "x-forwarded-for": "not-an-address" };
			expect((await get("/music/index.json", invalid, "192.0.2.1")).status).toBe(429);
		} finally {
			vi.useRealTimers();
		}
	});

	describe("in bytes", () => {
		const files = () => [sha256(PIECE), sha256(OTHER)];
		const from = (address: string) => ({ "x-forwarded-for": `198.51.100.1, ${address}` });
		beforeEach(() => {
			vi.useFakeTimers({ toFake: ["Date"] });
		});
		afterEach(() => {
			vi.useRealTimers();
		});

		it("lets an address have every piece three times in ten minutes, then no more", async () => {
			const { get } = await service();
			for (let set = 0; set < 3; set++) {
				for (const file of files()) {
					expect((await get(`/music/${file}.mp3`, from("203.0.113.7"))).status).toBe(200);
				}
			}
			const refused = await get(`/music/${sha256(PIECE)}.mp3`, from("203.0.113.7"));
			expect(refused.status).toBe(429);
			expect(refused.headers.get("cache-control")).toBe("no-store");
			expect(refused.headers.get("access-control-allow-origin")).toBe("*");
			expect((await get("/music/index.json", from("203.0.113.7"))).status).toBe(200);
			expect((await get(`/music/${sha256(PIECE)}.mp3`, from("203.0.113.8"))).status).toBe(200);

			vi.advanceTimersByTime(60_000);
			expect((await get(`/music/${sha256(PIECE)}.mp3`, from("203.0.113.7"))).status).toBe(429);
			vi.advanceTimersByTime(9 * 60_000);
			expect((await get(`/music/${sha256(PIECE)}.mp3`, from("203.0.113.7"))).status).toBe(200);
		});

		it("counts only the bytes it sends", async () => {
			const { get, head } = await service();
			for (let i = 0; i < 12; i++) {
				expect((await head(`/music/${sha256(PIECE)}.mp3`, from("203.0.113.7"))).status).toBe(200);
				await get(`/music/${"0".repeat(64)}.mp3`, from("203.0.113.7"));
			}
			for (const file of [...files(), ...files(), ...files()]) {
				expect((await get(`/music/${file}.mp3`, from("203.0.113.7"))).status).toBe(200);
			}
		});

		it("never stops a first download of the shipped pieces and a retry of all of them", async () => {
			const { get } = await service(vi.fn(), SHIPPED);
			const ask = (path: string) => get(path, from("203.0.113.7"));
			for (let attempt = 0; attempt < 2; attempt++) {
				const { files } = (await (await ask("/music/index.json")).json()) as { files: string[] };
				expect(files.length).toBeGreaterThan(0);
				for (const file of files) {
					const res = await ask(`/music/${file}.mp3`);
					expect(res.status, file).toBe(200);
					await res.body?.cancel();
				}
			}
		});
	});
});
