// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { memoryStore } from "../../dictionaries/__tests__/memory-store";
import type { PianoPiece } from "../pieces";
import { fakeContext } from "./fake-context";

const fake = vi.hoisted(() => ({
	pieces: [] as unknown[],
	store: null as unknown,
	free: null as number | null,
	isOnline: true,
}));
vi.mock("../../db/index", () => ({ db: {} }));
vi.mock("../pieces", () => ({
	get PIANO_PIECES() {
		return fake.pieces;
	},
}));
vi.mock("../music-store", async (original) => ({
	...(await original<typeof import("../music-store")>()),
	musicStore: () => fake.store,
	readPieceRange: (piece: PianoPiece, offset: number, length: number) =>
		(fake.store as ReturnType<typeof memoryStore>).readRange(`${piece.hash}.mp3`, offset, length),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("../../../components/toast", () => ({ toast }));
vi.mock("../../../utils/reconnect", () => ({ isOnlineNow: () => fake.isOnline }));
vi.mock("../../originals/stream", () => ({ freeBytes: async () => fake.free }));

type Music = typeof import("../music");
let music: Music;
let store: ReturnType<typeof memoryStore>;

function pieceOf(id: string, size: number): { piece: PianoPiece; bytes: Uint8Array } {
	const bytes = new Uint8Array(size).fill(id.charCodeAt(0));
	const hash = createHash("sha256").update(bytes).digest("hex");
	return { piece: { id, hash, bytes: size } as PianoPiece, bytes };
}
const a = pieceOf("aria", 100);
const b = pieceOf("ballade", 200);
const c = pieceOf("clair", 300);
const all = [a, b, c];
const fileOf = ({ piece }: { piece: PianoPiece }) => `${piece.hash}.mp3`;
const ids = () => music.getMusicState().pieces.map(({ id }) => id);

type Index = { files: string[]; withdrawn: string[] };
/** The catalog: what it answers for the index, and for each file a body or a function. */
const server = {
	index: (() => Response.json({})) as () => Response | Promise<Response>,
	files: new Map<string, (signal: AbortSignal) => Response | Promise<Response>>(),
	requests: [] as string[],
	serve(index: Partial<Index> = {}) {
		const answer = { files: all.map(({ piece }) => piece.hash), withdrawn: [], ...index };
		server.index = () => Response.json(answer);
	},
};

/** A body that has sent `first` and then waits until the test closes it or the request is aborted. */
function openBody(first: Uint8Array, signal: AbortSignal) {
	let control!: ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			control = controller;
			controller.enqueue(first);
			signal.addEventListener("abort", () => controller.error(signal.reason));
		},
	});
	return { response: new Response(body), control };
}

const offline = async () => {
	fake.isOnline = false;
	throw new TypeError("Failed to fetch");
};

/** Loads the module as a fresh app start; the store and the server stay. */
async function restartApp() {
	vi.resetModules();
	music = await import("../music");
}

beforeEach(async () => {
	store = memoryStore();
	const { has } = store;
	store.has = async (name, size?: number) =>
		(await has(name)) && (size === undefined || store.files.get(name)?.byteLength === size);
	fake.store = store;
	fake.free = null;
	fake.isOnline = true;
	fake.pieces = all.map(({ piece }) => piece);
	server.serve();
	server.files = new Map(
		all.map((entry) => [fileOf(entry), () => new Response(entry.bytes as BodyInit)]),
	);
	server.requests = [];
	toast.success.mockClear();
	toast.error.mockClear();
	vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
		const path = new URL(url).pathname;
		server.requests.push(path);
		if (path === "/music/index.json") return server.index();
		const answer = server.files.get(path.replace("/music/", ""));
		return answer ? answer(init.signal as AbortSignal) : new Response("", { status: 404 });
	});
	await restartApp();
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("the engine on the stored pieces", () => {
	it("starts to play when the first piece is stored, from its own bytes", async () => {
		const segments = [{ offset: 0, bytes: a.piece.bytes }];
		const piece = { ...a.piece, seconds: 10, segments } as PianoPiece;
		fake.pieces = [piece];
		const audio = fakeContext();
		vi.stubGlobal("AudioContext", function AudioContext() {
			return audio.context;
		});
		const { createBrowserEngine } = await import("../engine");
		const onStatus = vi.fn();
		const layers = [{ id: "piano" as const, volume: 0.5 }];
		createBrowserEngine(onStatus).apply({ mode: "playing", master: 0.5, layers });
		await music.checkMusic();
		expect(onStatus.mock.lastCall?.[0]).toEqual({ piano: "not-downloaded" });
		expect(server.requests).toEqual(["/music/index.json"]);

		await music.startMusicDownload();
		await vi.waitFor(() => expect(onStatus.mock.lastCall?.[0]).toEqual({ piano: "playing" }));
		expect(onStatus.mock.lastCall?.[1].piece).toBe(piece);
		const [read] = audio.context.decodeAudioData.mock.calls[0];
		expect(new Uint8Array(read)).toEqual(a.bytes);
	});

	it("drops a stored piece whose file is damaged, says so, and Download brings it back", async () => {
		const segments = [{ offset: 0, bytes: a.piece.bytes }];
		fake.pieces = [{ ...a.piece, seconds: 10, segments } as PianoPiece];
		await music.startMusicDownload();
		store.files.set(fileOf(a), new Uint8Array(a.piece.bytes));
		const audio = fakeContext();
		audio.context.decodeAudioData.mockRejectedValueOnce(new Error("bad"));
		vi.stubGlobal("AudioContext", function AudioContext() {
			return audio.context;
		});
		const { createBrowserEngine } = await import("../engine");
		const onStatus = vi.fn();
		const layers = [{ id: "piano" as const, volume: 0.5 }];
		createBrowserEngine(onStatus).apply({ mode: "playing", master: 0.5, layers });
		await vi.waitFor(() =>
			expect(music.getMusicState()).toMatchObject({
				availability: "not-downloaded",
				error: "failed",
				bytesMissing: a.piece.bytes,
			}),
		);
		expect(store.files.size).toBe(0);

		await music.startMusicDownload();
		expect(store.files.get(fileOf(a))).toEqual(a.bytes);
		expect(music.getMusicState().error).toBeNull();
		await vi.waitFor(() => expect(onStatus.mock.lastCall?.[0]).toEqual({ piano: "playing" }));
	});

	it("keeps an intact piece that did not play, and one it cannot read", async () => {
		await music.startMusicDownload();
		await music.recheckPiece(a.piece);
		store.readRange = async () => {
			throw new DOMException("no access", "SecurityError");
		};
		await music.recheckPiece(b.piece);
		expect(ids()).toEqual(["aria", "ballade", "clair"]);
		expect(music.getMusicState().error).toBeNull();
	});
});

describe("the piano download", () => {
	it("reads not-downloaded with the size, fetches no piece before the tap, then stores all", async () => {
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({
			availability: "not-downloaded",
			bytesPresent: 0,
			bytesMissing: 600,
			run: null,
			isChecking: false,
		});
		expect(server.requests).toEqual(["/music/index.json"]);

		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({
			availability: "downloaded",
			bytesPresent: 600,
			bytesMissing: 0,
			run: null,
			error: null,
		});
		expect(ids()).toEqual(["aria", "ballade", "clair"]);
		expect([...store.files.keys()].sort()).toEqual(all.map(fileOf).sort());
	});

	it("offers the first piece while the next one loads, with the progress readable at any time", async () => {
		let body: ReturnType<typeof openBody> | undefined;
		server.files.set(fileOf(b), (signal) => {
			body = openBody(b.bytes.slice(0, 50), signal);
			return body.response;
		});
		await music.checkMusic();
		const done = music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(150));
		expect(ids()).toEqual(["aria"]);
		expect(music.getMusicState()).toMatchObject({
			availability: "partly",
			run: { totalBytes: 600, isCancelling: false },
		});
		expect(music.startMusicDownload()).toBe(done);

		body?.control.enqueue(b.bytes.slice(50));
		body?.control.close();
		await done;
		expect(music.getMusicState().availability).toBe("downloaded");
	});

	it("keeps finished pieces on a cancel, drops the half one and starts it over next time", async () => {
		const serveB = server.files.get(fileOf(b)) as () => Response;
		server.files.set(fileOf(b), (signal) => openBody(b.bytes.slice(0, 50), signal).response);
		await music.checkMusic();
		const done = music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(150));
		music.cancelMusicDownload();
		expect(music.getMusicState().run?.isCancelling).toBe(true);
		await done;
		expect(music.getMusicState()).toMatchObject({
			availability: "partly",
			bytesPresent: 100,
			bytesMissing: 500,
			run: null,
			error: null,
		});
		expect([...store.files.keys()]).toEqual([fileOf(a)]);

		server.files.set(fileOf(b), serveB);
		server.requests = [];
		await music.startMusicDownload();
		expect(music.getMusicState().availability).toBe("downloaded");
		expect(server.requests).not.toContain(`/music/${fileOf(a)}`);
	});

	it("runs again when Download is tapped while a cancelled run still ends", async () => {
		server.files.set(fileOf(a), (signal) => {
			server.files.set(fileOf(a), () => new Response(a.bytes as BodyInit));
			return openBody(a.bytes.slice(0, 10), signal).response;
		});
		await music.checkMusic();
		void music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(10));
		music.cancelMusicDownload();
		await music.startMusicDownload();
		expect(music.getMusicState().availability).toBe("downloaded");
	});

	it.each([
		["Cancel", () => music.cancelMusicDownload()],
		["Remove", () => music.removeMusic()],
	])("does not run again when %s follows that tap", async (_, undo) => {
		server.files.set(fileOf(b), (signal) => openBody(b.bytes.slice(0, 50), signal).response);
		await music.checkMusic();
		void music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(150));
		music.cancelMusicDownload();
		const again = music.startMusicDownload();
		server.requests = [];
		await undo();
		await again;
		expect(music.getMusicState().run).toBeNull();
		expect(server.requests).toEqual([]);
	});

	it("ends at once when cancelled before the catalog answers", async () => {
		vi.stubGlobal(
			"fetch",
			(_: string, { signal }: RequestInit) =>
				new Promise((_resolve, reject) => {
					signal?.addEventListener("abort", () => reject(signal.reason));
				}),
		);
		vi.useFakeTimers();
		const done = music.startMusicDownload();
		await vi.advanceTimersByTimeAsync(0);
		music.cancelMusicDownload();
		await done;
		expect(music.getMusicState()).toMatchObject({ run: null, error: null });
	});

	it("ends as needs-connection when the connection breaks inside a piece", async () => {
		fake.isOnline = false;
		server.files.set(fileOf(b), (signal) => {
			const { response, control } = openBody(b.bytes.slice(0, 50), signal);
			queueMicrotask(() => control.error(new TypeError("network error")));
			return response;
		});
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ error: "needs-connection", run: null });
		expect([...store.files.keys()]).toEqual([fileOf(a)]);
	});

	it("ends as needs-connection when a body closes early or stalls", async () => {
		fake.isOnline = false;
		server.files.set(fileOf(a), () => new Response(a.bytes.slice(0, 40) as BodyInit));
		await music.startMusicDownload();
		expect(music.getMusicState().error).toBe("needs-connection");

		vi.useFakeTimers();
		server.files.set(fileOf(a), (signal) => openBody(a.bytes.slice(0, 10), signal).response);
		const done = music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(10));
		expect(music.getMusicState().error).toBeNull();
		await vi.advanceTimersByTimeAsync(30_000);
		await done;
		expect(music.getMusicState().error).toBe("needs-connection");
		expect(store.files.size).toBe(0);
	});

	it("blames the catalog, not the connection, when the device is online", async () => {
		server.index = async () => {
			throw new TypeError("Failed to fetch");
		};
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ availability: "unavailable", isOffline: false });
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ error: "unavailable", run: null });
	});

	it("wants piano in the mix from the first piece on, not after a download without one", async () => {
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		server.files.set(fileOf(b), async () => {
			await held;
			return new Response(b.bytes as BodyInit);
		});
		const done = music.startMusicDownload();
		expect(music.hasAwaitedPiece()).toBe(false);
		await vi.waitFor(() => expect(music.hasAwaitedPiece()).toBe(true));
		expect(ids()).toEqual(["aria"]);
		music.stopAwaitingPiece();
		release();
		await done;
		expect(ids()).toHaveLength(3);
		expect(music.hasAwaitedPiece()).toBe(false);

		store.files.delete(fileOf(c));
		await music.checkMusic();
		await music.startMusicDownload();
		expect(ids()).toHaveLength(3);
		expect(music.hasAwaitedPiece(), "the rest brings no piano back").toBe(false);
	});

	it.each(["failed", "cancelled"])("a %s first download asks for no piano later", async (how) => {
		if (how === "failed") server.index = offline;
		const done = music.startMusicDownload();
		if (how === "cancelled") music.cancelMusicDownload();
		await done;
		expect(music.getMusicState().isAwaited).toBe(false);
	});

	it("never keeps a piece whose bytes do not match, and still fetches the others", async () => {
		server.files.set(fileOf(a), () => new Response(new Uint8Array(100) as BodyInit));
		server.files.set(fileOf(b), () => new Response(new Uint8Array(999) as BodyInit));
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ availability: "partly", error: "failed" });
		expect([...store.files.keys()]).toEqual([fileOf(c)]);
	});

	it.each([
		["the store names it", new DOMException("full", "QuotaExceededError"), null],
		["only the free space shows it", new Error("write failed"), 10],
	])("ends as not-enough-space when %s", async (_, error, free) => {
		fake.free = free;
		const { begin } = store;
		let parts = 0;
		store.begin = async () => {
			const writer = await begin();
			if (++parts < 2) return writer;
			return {
				...writer,
				append: async () => {
					throw error;
				},
			};
		};
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({
			availability: "partly",
			error: "not-enough-space",
			run: null,
		});
		expect([...store.files.keys()]).toEqual([fileOf(a)]);
	});

	it("fails without calling it a full disk when a write breaks and there is room", async () => {
		fake.free = 1_000_000;
		store.begin = async () => {
			throw new Error("write failed");
		};
		await music.startMusicDownload();
		expect(music.getMusicState().error).toBe("failed");
	});
});

describe("what the state derives from", () => {
	it("keeps finished pieces over an app kill, starts nothing itself and sweeps the old half file", async () => {
		store.files.set(fileOf(a), a.bytes);
		store.files.set("incoming-1.part", b.bytes.slice(0, 50));
		await restartApp();
		music.startMusicMaintenance();
		await vi.waitFor(() => expect(music.getMusicState().availability).toBe("partly"));
		await music.checkMusic();
		expect(ids()).toEqual(["aria"]);
		expect([...store.files.keys()]).toEqual([fileOf(a)]);
		expect(new Set(server.requests)).toEqual(new Set(["/music/index.json"]));
	});

	it("asks the catalog nothing at the start when no piece is stored", async () => {
		const list = vi.spyOn(store, "list");
		const has = vi.spyOn(store, "has");
		music.startMusicMaintenance();
		await vi.waitFor(() => expect(has).toHaveBeenCalledTimes(3));
		await new Promise((resolve) => setTimeout(resolve));
		expect(list).toHaveBeenCalled();
		expect(server.requests).toEqual([]);
	});

	it("leaves a young part to the tab that writes it", async () => {
		store.files.set("incoming-1.part", b.bytes);
		await music.sweepMusic(60 * 60 * 1000 - 1);
		expect(store.files.size).toBe(1);
		await music.sweepMusic(60 * 60 * 1000);
		expect(store.files.size).toBe(0);
	});

	it("after an update keeps unchanged pieces, misses only the new one and deletes the gone one", async () => {
		fake.pieces = [a.piece, b.piece];
		await music.startMusicDownload();
		fake.pieces = [b.piece, c.piece];
		await restartApp();
		await music.sweepMusic();
		await music.checkMusic();
		expect([...store.files.keys()]).toEqual([fileOf(b)]);
		expect(music.getMusicState()).toMatchObject({
			availability: "partly",
			bytesPresent: 200,
			bytesMissing: 300,
		});
	});

	it("counts an evicted or damaged file as missing", async () => {
		await music.startMusicDownload();
		store.files.delete(fileOf(a));
		store.files.set(fileOf(b), new Uint8Array(3));
		await music.checkMusic();
		expect(ids()).toEqual(["clair"]);
		expect(music.getMusicState().bytesMissing).toBe(300);
		await music.startMusicDownload();
		expect(music.getMusicState().availability).toBe("downloaded");
	});

	it("does not throw when the storage itself fails", async () => {
		store.has = store.list = async () => {
			throw new DOMException("no access", "SecurityError");
		};
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ availability: "not-downloaded", pieces: [] });
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ error: "failed", run: null });
		await music.removeMusic();
		expect(music.getMusicState().error).toBe("failed");
	});

	it("is unavailable and asks nothing without a store or with the draft manifest", async () => {
		fake.store = null;
		await music.checkMusic();
		await music.startMusicDownload();
		fake.store = store;
		fake.pieces = [];
		await music.checkMusic();
		await music.startMusicDownload();
		music.startMusicMaintenance();
		await music.removeMusic();
		expect(music.getMusicState()).toMatchObject({ availability: "unavailable", bytesMissing: 0 });
		expect(server.requests).toEqual([]);
	});
});

describe("the catalog's index", () => {
	it("deletes a withdrawn piece, and does not offer it again", async () => {
		await music.startMusicDownload();
		server.serve({ files: [a.piece.hash, c.piece.hash], withdrawn: ["ballade"] });
		await restartApp();
		music.startMusicMaintenance();
		await vi.waitFor(() => expect(store.files.has(fileOf(b))).toBe(false));
		await music.checkMusic();
		expect(ids()).toEqual(["aria", "clair"]);
		expect(music.getMusicState()).toMatchObject({ availability: "downloaded", bytesMissing: 0 });
	});

	it("keeps a new recording under an id that was withdrawn before", async () => {
		server.serve({ withdrawn: ["ballade"] });
		await music.startMusicDownload();
		await music.checkMusic();
		expect(ids()).toEqual(["aria", "ballade", "clair"]);
	});

	const outages: [string, () => Response | Promise<Response>][] = [
		["offline", offline],
		["404", () => new Response("", { status: 404 })],
		["503", () => new Response("", { status: 503 })],
		["no JSON", () => new Response("<html>")],
	];
	it.each(outages)("offers no download but keeps stored pieces playable: %s", async (_, answer) => {
		store.files.set(fileOf(a), a.bytes);
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ availability: "partly", bytesMissing: 500 });
		server.index = answer;
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({
			availability: "unavailable",
			bytesMissing: 0,
			isChecking: false,
		});
		expect(ids()).toEqual(["aria"]);
		expect(store.files.size).toBe(1);
	});

	it("does not call the set complete while the catalog lacks a piece", async () => {
		store.files.set(fileOf(a), a.bytes);
		server.serve({ files: [a.piece.hash] });
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ availability: "unavailable", bytesMissing: 0 });
		expect(ids()).toEqual(["aria"]);
	});

	it("takes back a failed piece's reason once that piece is withdrawn", async () => {
		server.files.delete(fileOf(c));
		await music.startMusicDownload();
		expect(music.getMusicState().error).toBe("failed");
		server.serve({ files: [a.piece.hash, b.piece.hash], withdrawn: ["clair"] });
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ availability: "downloaded", error: null });
	});

	it("keeps the newer answer when an older question fails late", async () => {
		const answer = server.index;
		let fail!: (err: Error) => void;
		server.index = () =>
			new Promise((_, reject) => {
				fail = reject;
			});
		const checked = music.checkMusic();
		await vi.waitFor(() => expect(server.requests).toHaveLength(1));
		server.index = answer;
		server.files.delete(fileOf(b));
		await music.startMusicDownload();
		fail(new TypeError("Failed to fetch"));
		await checked;
		expect(music.getMusicState()).toMatchObject({ availability: "partly", bytesMissing: 200 });
	});

	it("gives up on an index that never answers", async () => {
		vi.spyOn(AbortSignal, "timeout").mockReturnValue(
			AbortSignal.abort(new DOMException("late", "TimeoutError")),
		);
		vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
			init.signal?.throwIfAborted();
			return new Promise(() => {});
		});
		await music.checkMusic();
		expect(AbortSignal.timeout).toHaveBeenCalledWith(10_000);
		expect(music.getMusicState()).toMatchObject({
			availability: "unavailable",
			isChecking: false,
		});
		vi.restoreAllMocks();
	});

	it("says a download needs a connection when the index cannot be reached", async () => {
		await music.checkMusic();
		server.index = offline;
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ error: "needs-connection", run: null });
	});

	it("reads a complete set as downloaded without the catalog", async () => {
		await music.startMusicDownload();
		server.index = offline;
		await music.checkMusic();
		expect(music.getMusicState().availability).toBe("downloaded");
	});
});

describe("removing the pieces", () => {
	it("deletes every file and reports size 0", async () => {
		await music.startMusicDownload();
		store.files.set("incoming-1.part", new Uint8Array(5));
		await music.removeMusic();
		expect(store.files.size).toBe(0);
		expect(music.getMusicState()).toMatchObject({
			availability: "not-downloaded",
			bytesPresent: 0,
			bytesMissing: 600,
			error: null,
		});
	});

	it("ends a download in flight first, so nothing lands after it", async () => {
		server.files.set(fileOf(b), (signal) => openBody(b.bytes.slice(0, 50), signal).response);
		await music.checkMusic();
		void music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(150));
		await music.removeMusic();
		expect(store.files.size).toBe(0);
		expect(music.getMusicState()).toMatchObject({ bytesPresent: 0, run: null });
	});

	it("lets a download started during the removal wait for it", async () => {
		await music.startMusicDownload();
		const { remove } = store;
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const removed = vi.fn(async (name: string) => {
			await held;
			await remove(name);
		});
		store.remove = removed;
		void music.removeMusic();
		await vi.waitFor(() => expect(removed).toHaveBeenCalled());
		server.requests = [];
		const done = music.startMusicDownload();
		await new Promise((resolve) => setTimeout(resolve));
		expect(server.requests).toEqual([]);
		release();
		await done;
		expect(music.getMusicState().availability).toBe("downloaded");
		expect(store.files.size).toBe(3);
	});

	it("says it failed when a file stays", async () => {
		await music.startMusicDownload();
		store.remove = async () => {
			throw new Error("locked");
		};
		expect(await music.removeMusic()).toBe(false);
		expect(music.getMusicState()).toMatchObject({ error: null, bytesPresent: 600 });
	});

	it("says that a download needs a connection when the pieces go without one", async () => {
		await music.startMusicDownload();
		Object.assign(server, { index: offline });
		await music.checkMusic();
		expect(await music.removeMusic()).toBe(true);
		expect(music.getMusicState()).toMatchObject({ error: "needs-connection", bytesPresent: 0 });
	});

	it("takes back what an earlier download failed with once all is gone", async () => {
		server.files.delete(fileOf(c));
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ error: "failed", bytesPresent: 300 });
		expect(await music.removeMusic()).toBe(true);
		expect(music.getMusicState()).toMatchObject({ error: null, bytesPresent: 0 });
	});
});

describe("a cancel before the catalog answers", () => {
	it("keeps the reason of the failed try before it, so it can be tried again", async () => {
		await music.checkMusic();
		Object.assign(server, { index: offline });
		await music.startMusicDownload();
		expect(music.getMusicState().error).toBe("needs-connection");
		let fail!: (err: Error) => void;
		const held = new Promise<Response>((_, reject) => {
			fail = reject;
		});
		Object.assign(server, { index: () => held });
		const again = music.startMusicDownload();
		expect(music.getMusicState().error).toBeNull();
		music.cancelMusicDownload();
		fail(new TypeError("aborted"));
		await again;
		expect(music.getMusicState()).toMatchObject({ run: null, error: "needs-connection" });
	});
});

describe("how a download's end is told", () => {
	it("says it in a toast while no mixer is open", async () => {
		await music.startMusicDownload();
		expect(toast.success.mock.calls).toEqual([["Piano pieces are on this device"]]);
		expect(toast.error).not.toHaveBeenCalled();
	});

	it.each([
		["needs a connection", () => Object.assign(server, { index: offline })],
		["couldn't download", () => server.files.clear()],
	])("names the reason: %s", async (reason, breakIt) => {
		breakIt();
		await music.startMusicDownload();
		expect(toast.error.mock.calls).toEqual([[`Piano pieces: ${reason}`]]);
		expect(toast.success).not.toHaveBeenCalled();
	});

	it("says nothing after a cancel", async () => {
		server.files.set(fileOf(a), (signal) => openBody(a.bytes.slice(0, 10), signal).response);
		const done = music.startMusicDownload();
		await vi.waitFor(() => expect(music.getMusicState().run?.doneBytes).toBe(10));
		music.cancelMusicDownload();
		await done;
		expect(toast.success).not.toHaveBeenCalled();
		expect(toast.error).not.toHaveBeenCalled();
	});

	it("a listener that is no mixer, like the engine, does not keep the toast away", async () => {
		music.subscribeMusic(() => {});
		await music.startMusicDownload();
		expect(toast.success).toHaveBeenCalledOnce();
	});

	it("fails when the catalog answers but serves no piece", async () => {
		server.serve({ files: [] });
		await music.startMusicDownload();
		expect(music.getMusicState()).toMatchObject({ error: "failed", run: null });
	});
});

describe("what the first check knows", () => {
	it("counts every piece until the catalog has said what it serves", async () => {
		expect(music.getMusicState()).toMatchObject({ hasChecked: false, pieceCount: 3 });
		server.serve({ files: [a.piece.hash, b.piece.hash] });
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ hasChecked: true, pieceCount: 2 });
	});

	it("ends also without an answer, and tells offline from a catalog without pieces", async () => {
		const none = { hasChecked: true, availability: "unavailable" };
		server.index = offline;
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ ...none, isOffline: true });
		server.index = () => new Response("", { status: 404 });
		await music.checkMusic();
		expect(music.getMusicState()).toMatchObject({ ...none, isOffline: false });
	});
});
