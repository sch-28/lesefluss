import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	userData: "",
	handlers: new Map<string, (event: unknown, payload?: unknown) => unknown>(),
	senderWindow: vi.fn(),
	chunkDelayMs: undefined as number | undefined,
	saveTo: null as string | null,
}));

vi.mock("electron", () => ({
	app: { getPath: (which: string) => (which === "downloads" ? os.tmpdir() : state.userData) },
	ipcMain: {
		handle: (channel: string, handler: (event: unknown, payload?: unknown) => unknown) =>
			state.handlers.set(channel, handler),
	},
	dialog: {
		showSaveDialog: async () =>
			state.saveTo ? { canceled: false, filePath: state.saveTo } : { canceled: true },
	},
	protocol: { handle: vi.fn() },
}));
vi.mock("./ipc", () => ({ senderWindow: state.senderWindow }));
vi.mock("./dev-env", () => ({ DEV_URL: undefined }));
vi.mock("./protocol", () => ({ APP_ORIGIN: "app://localhost", ORIGINAL_SCHEME: "original" }));
vi.mock("./e2e-hooks", () => ({
	e2eImportChunkDelayMs: () => state.chunkDelayMs,
	e2eRecordOriginalRequest: () => {},
	isE2E: () => false,
}));

const sent: unknown[] = [];
const listeners = new Map<string, (details?: unknown) => void>();
const sender = {
	isDestroyed: () => false,
	send: (_channel: string, p: unknown) => sent.push(p),
	on: (name: string, listener: (details?: unknown) => void) => listeners.set(name, listener),
	once: (name: string, listener: (details?: unknown) => void) => listeners.set(name, listener),
	off: (name: string) => listeners.delete(name),
};
const call = (channel: string, payload?: unknown) =>
	state.handlers.get(channel)?.({ sender }, payload);
const stored = () => readdirSync(path.join(state.userData, "originals")).sort();

let source: string;

beforeEach(async () => {
	vi.resetModules();
	state.handlers.clear();
	state.senderWindow.mockReset();
	state.chunkDelayMs = undefined;
	state.saveTo = null;
	sent.length = 0;
	listeners.clear();
	state.userData = mkdtempSync(path.join(os.tmpdir(), "lesefluss-originals-ipc-"));
	source = path.join(state.userData, "comic.cbz");
	writeFileSync(source, Buffer.alloc(3 * 1024 * 1024, 7));
	(await import("./originals")).registerOriginalsHandlers();
});
afterEach(() => rmSync(state.userData, { recursive: true, force: true }));

describe("originals IPC", () => {
	it("checks the caller on every channel before it touches the store", async () => {
		state.senderWindow.mockImplementation(() => {
			throw new Error("ipc: refused a call from outside the app");
		});
		const calls: [string, unknown][] = [
			["originals:call", { op: "begin" }],
			["originals:import", { path: source, id: "x", maxBytes: 10 }],
			["originals:import-cancel", { id: "x" }],
			["originals:export", { name: "a", fileName: "a" }],
		];
		for (const [channel, payload] of calls) {
			await expect(async () => call(channel, payload)).rejects.toThrow("refused");
		}
		expect(state.senderWindow).toHaveBeenCalledTimes(calls.length);
		expect(readdirSync(state.userData)).toEqual(["comic.cbz"]);
	});

	it("refuses malformed calls, appends over 16 MB and bad import requests", async () => {
		await expect(async () => call("originals:call", { op: "format" })).rejects.toThrow("bad call");
		await expect(async () => call("originals:call", { op: "size" })).rejects.toThrow("BAD_NAME");
		const part = (await call("originals:call", { op: "begin" })) as string;
		await expect(async () =>
			call("originals:call", {
				op: "append",
				name: part,
				bytes: new Uint8Array(16 * 1024 ** 2 + 1),
			}),
		).rejects.toThrow("at most 16 MB");
		for (const bad of [
			{ path: source, id: "../x", maxBytes: 10 },
			{ path: source, id: "x", maxBytes: 0 },
			{ path: source, id: "x", maxBytes: 1.5 },
			{ path: 7, id: "x", maxBytes: 10 },
		]) {
			await expect(async () => call("originals:import", bad)).rejects.toThrow("bad import");
		}
	});

	it("copies a file with progress for its own id, and refuses an id already running", async () => {
		state.chunkDelayMs = 5;
		const first = call("originals:import", { path: source, id: "one", maxBytes: 10 * 1024 ** 2 });
		await expect(async () =>
			call("originals:import", { path: source, id: "one", maxBytes: 10 * 1024 ** 2 }),
		).rejects.toThrow("in use");
		const result = (await first) as { part: string; size: number };
		expect(result.size).toBe(3 * 1024 * 1024);
		expect(stored()).toEqual([result.part]);
		expect(sent.at(-1)).toEqual({ id: "one", bytes: 3 * 1024 * 1024 });
	});

	it("runs at most two imports at once", async () => {
		state.chunkDelayMs = 5;
		const request = (id: string) =>
			call("originals:import", { path: source, id, maxBytes: 10 * 1024 ** 2 });
		const running = [request("a"), request("b")];
		await expect(async () => request("c")).rejects.toThrow("too many imports");
		await Promise.all(running);
		await expect(request("c")).resolves.toMatchObject({ size: 3 * 1024 * 1024 });
	});

	it("cancels the running import by its id and keeps no part", async () => {
		state.chunkDelayMs = 20;
		const running = call("originals:import", { path: source, id: "two", maxBytes: 10 * 1024 ** 2 });
		await vi.waitFor(() => expect(sent.length).toBeGreaterThan(0));
		await call("originals:import-cancel", { id: "other" });
		await call("originals:import-cancel", { id: "two" });
		await expect(running).rejects.toThrow("CANCELLED");
		expect(stored()).toEqual([]);
	});

	it("stops an import whose page reloads, but not for a route change in the page", async () => {
		state.chunkDelayMs = 20;
		const request = (id: string) =>
			call("originals:import", { path: source, id, maxBytes: 10 * 1024 ** 2 });
		const navigate = (details: object) => listeners.get("did-start-navigation")?.(details);

		const kept = request("route");
		navigate({ isMainFrame: true, isSameDocument: true });
		navigate({ isMainFrame: false, isSameDocument: false });
		await expect(kept).resolves.toMatchObject({ size: 3 * 1024 * 1024 });

		const dropped = request("reload");
		navigate({ isMainFrame: true, isSameDocument: false });
		await expect(dropped).rejects.toThrow("CANCELLED");
		expect(stored()).toHaveLength(1);
		expect(listeners.size).toBe(0);
	});

	it("exports only through the save dialog the user answered", async () => {
		const result = (await call("originals:import", {
			path: source,
			id: "three",
			maxBytes: 10 * 1024 ** 2,
		})) as { part: string; sha256: string };
		const name = `${result.sha256}.cbz`;
		await call("originals:call", { op: "commit", name: result.part, to: name });

		expect(await call("originals:export", { name, fileName: "../a.cbz" })).toBe("dismissed");
		state.saveTo = path.join(state.userData, "copy.cbz");
		expect(await call("originals:export", { name, fileName: "a.cbz" })).toBe("exported");
		expect(readdirSync(state.userData)).toContain("copy.cbz");
	});
});
