import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Message = { id: number; call?: { op: string }; rollbackIfOpen?: true };

const workers = vi.hoisted(() => [] as Array<{ posted: Message[]; emit: (e: string) => boolean }>);
const ipcHandlers = vi.hoisted(() => new Map<string, (event: unknown, call: unknown) => unknown>());

vi.mock("node:worker_threads", () => ({
	Worker: class extends EventEmitter {
		posted: Message[] = [];
		constructor() {
			super();
			workers.push(this);
		}
		postMessage(message: Message) {
			this.posted.push(message);
			queueMicrotask(() => this.emit("message", { id: message.id, ok: true }));
		}
		terminate() {
			return Promise.resolve(0);
		}
	},
}));
vi.mock("electron", () => ({
	app: { getPath: () => "/tmp/lesefluss-test" },
	ipcMain: { handle: (channel: string, fn: never) => ipcHandlers.set(channel, fn) },
}));
vi.mock("./ipc", () => ({ senderWindow: () => ({}) }));

const { registerDbHandlers, watchForAbandonedTransactions } = await import("./db-host");
const { CHANNELS } = await import("../shared/ipc-contract");

function fakeWindow() {
	const contents = new EventEmitter();
	return {
		win: { webContents: contents } as never,
		crash: () => contents.emit("render-process-gone"),
	};
}

const dbCall = (call: { op: string }) => ipcHandlers.get(CHANNELS.db)?.({}, call);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("watchForAbandonedTransactions", () => {
	beforeEach(() => {
		registerDbHandlers();
	});

	it("starts no database worker for a page that crashes before it used the database", async () => {
		const { win, crash } = fakeWindow();
		watchForAbandonedTransactions(win);
		crash();
		await flush();
		expect(workers).toHaveLength(0);
	});

	it("rolls back what the crashed page left open in the running worker", async () => {
		await dbCall({ op: "open" });
		expect(workers).toHaveLength(1);
		const { win, crash } = fakeWindow();
		watchForAbandonedTransactions(win);
		crash();
		await flush();
		expect(workers).toHaveLength(1);
		expect(workers[0].posted.at(-1)).toMatchObject({ rollbackIfOpen: true });
		expect(workers[0].posted.at(-1)?.call).toBeUndefined();
	});

	it("leaves a worker that already stopped alone: its transaction went with it", async () => {
		const { win, crash } = fakeWindow();
		watchForAbandonedTransactions(win);
		workers[0].emit("exit");
		const postedBefore = workers[0].posted.length;
		crash();
		await flush();
		expect(workers).toHaveLength(1);
		expect(workers[0].posted).toHaveLength(postedBefore);
	});
});
