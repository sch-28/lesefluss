import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupArchive } from "../archive-client";
import { inThreadChannel } from "../archive-client";
import type { BackupSink } from "../sinks";
import type { WriteBackupOptions } from "../write-backup";

const write = vi.hoisted(() => ({
	impl: async (_zip: BackupArchive, _options: WriteBackupOptions): Promise<unknown> => ({}),
}));
vi.mock("../write-backup", () => ({
	writeBackup: (zip: BackupArchive, options: WriteBackupOptions) => write.impl(zip, options),
}));
vi.mock("../../sync/index", () => ({ withSyncLock: () => Promise.reject(new Error("unused")) }));

const {
	abandonBackup,
	cancelBackup,
	deliverBackup,
	getBackupJob,
	resetBackup,
	startBackup,
	subscribeBackupJob,
} = await import("../index");

function memorySink() {
	const sink = {
		format: "file" as const,
		file: undefined as Blob | undefined,
		discarded: 0,
		delivered: 0,
		async append() {},
		async close(file: Blob | undefined) {
			sink.file = file;
		},
		async discard() {
			sink.discarded++;
		},
		async deliver() {
			sink.delivered++;
			return true;
		},
	};
	return sink satisfies BackupSink;
}

/** The sync lock's contract: one holder at a time, in call order. */
function queueLock() {
	let tail: Promise<unknown> = Promise.resolve();
	const order: string[] = [];
	const lock = <T>(fn: () => Promise<T>): Promise<T> => {
		const run = tail.then(fn);
		tail = run.catch(() => undefined);
		return run;
	};
	return { lock, order };
}

let sinks: ReturnType<typeof memorySink>[];
let sync: ReturnType<typeof queueLock>;
const deps = () => ({
	createSink: () => {
		const sink = memorySink();
		sinks.push(sink);
		return sink;
	},
	openChannel: async () => inThreadChannel(),
	exclusive: sync.lock,
	appVersion: async () => "1.0.0",
	now: () => new Date(2026, 10, 5, 23, 59),
});

beforeEach(async () => {
	sinks = [];
	sync = queueLock();
	write.impl = async (zip) => {
		await zip.add("manifest.json", { kind: "text", value: "{}" });
		return {};
	};
	await resetBackup();
});

describe("backup job", () => {
	it("runs to done with the dated file name and hands the zip over once", async () => {
		const seen: string[] = [];
		const unsubscribe = subscribeBackupJob(() => seen.push(getBackupJob().status));
		await startBackup(deps());
		unsubscribe();
		const job = getBackupJob();
		expect(job).toMatchObject({
			status: "done",
			fileName: "lesefluss-backup-2026-11-05.zip",
			leftOut: [],
		});
		expect(job.status === "done" && job.bytes).toBe(sinks[0].file?.size);
		expect(seen[0]).toBe("running");
		expect(sinks[0]).toMatchObject({ delivered: 1, discarded: 0 });
		expect(await deliverBackup()).toBe(true);
		expect(sinks[0].delivered).toBe(2);
	});

	it("ends with the books whose file the backup left out, each title and reason once (LESE-372)", async () => {
		write.impl = async (zip) => {
			await zip.add("manifest.json", { kind: "text", value: "{}" });
			return {
				leftOut: [
					{ bookId: "a", title: "One Piece 01", reason: "streamed" },
					{ bookId: "a2", title: "One Piece 01", reason: "streamed" },
					{ bookId: "b", title: "Scan 2019" },
				],
			};
		};
		await startBackup(deps());
		expect(getBackupJob()).toMatchObject({
			status: "done",
			leftOut: [
				{ title: "One Piece 01", reason: "streamed", count: 2 },
				{ title: "Scan 2019", reason: "not_here", count: 1 },
			],
		});
	});

	it("reports book progress while running", async () => {
		let whileRunning: ReturnType<typeof getBackupJob> | undefined;
		write.impl = async (_zip, options) => {
			options.onProgress?.({ book: 3, books: 10, bytes: 99 });
			whileRunning = getBackupJob();
			return {};
		};
		await startBackup(deps());
		expect(whileRunning).toEqual({
			status: "running",
			progress: { book: 3, books: 10, bytes: 99 },
		});
	});

	it("goes back to idle and drops the partial file on cancel", async () => {
		write.impl = async (_zip, options) => {
			cancelBackup();
			options.signal?.throwIfAborted();
			return {};
		};
		await startBackup(deps());
		expect(getBackupJob()).toEqual({ status: "idle" });
		expect(sinks[0]).toMatchObject({ discarded: 1, delivered: 0 });
		expect(await deliverBackup()).toBe(false);
	});

	it("keeps the failure for the page and drops the partial file", async () => {
		write.impl = async () => {
			throw new Error("disk full");
		};
		await startBackup(deps());
		expect(getBackupJob()).toEqual({ status: "failed", message: "disk full" });
		expect(sinks[0]).toMatchObject({ discarded: 1, delivered: 0 });
	});

	it("ignores a second start while one runs, and a new run replaces the old file", async () => {
		let release: (() => void) | undefined;
		write.impl = () => new Promise((resolve) => (release = () => resolve({})));
		const first = startBackup(deps());
		await startBackup(deps());
		expect(sinks).toHaveLength(1);
		await vi.waitFor(() => expect(release).toBeDefined());
		release?.();
		await first;
		write.impl = async () => ({});
		await startBackup(deps());
		expect(sinks).toHaveLength(2);
		expect(sinks[0].discarded).toBe(1);
	});

	it("reads the whole library under the sync lock, so a pull waits until the export has read it", async () => {
		let release: (() => void) | undefined;
		write.impl = async (zip) => {
			sync.order.push("export start");
			await new Promise<void>((resolve) => (release = resolve));
			await zip.add("manifest.json", { kind: "text", value: "{}" });
			sync.order.push("export end");
			return {};
		};
		const run = startBackup(deps());
		await vi.waitFor(() => expect(release).toBeDefined());
		const pull = sync.lock(async () => {
			sync.order.push("pull");
		});
		release?.();
		await Promise.all([run, pull]);
		expect(sync.order).toEqual(["export start", "export end", "pull"]);
		expect(getBackupJob().status).toBe("done");
	});

	it("sign-out abandons a running export: the lock frees without the export finishing", async () => {
		write.impl = (_zip, options) =>
			new Promise((_resolve, reject) => {
				sync.order.push("export start");
				options.signal?.addEventListener("abort", () => reject(options.signal?.reason));
			});
		const run = startBackup(deps());
		await vi.waitFor(() => expect(sync.order).toEqual(["export start"]));
		const signOut = sync.lock(async () => {
			sync.order.push("sign-out");
		});
		await abandonBackup();
		await Promise.all([run, signOut]);
		expect(sync.order).toEqual(["export start", "sign-out"]);
		expect(getBackupJob()).toEqual({ status: "idle" });
		expect(sinks[0]).toMatchObject({ delivered: 0 });
		expect(sinks[0].discarded).toBeGreaterThan(0);
	});

	it("abandoning drops a finished export, so the next account is not offered it", async () => {
		await startBackup(deps());
		await abandonBackup();
		expect(getBackupJob()).toEqual({ status: "idle" });
		expect(await deliverBackup()).toBe(false);
	});
});
