import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupSink } from "../sinks";
import type { WriteBackupOptions } from "../write-backup";
import type { ZipWriter } from "../zip";

const write = vi.hoisted(() => ({
	impl: async (_zip: ZipWriter, _options: WriteBackupOptions): Promise<unknown> => ({}),
}));
vi.mock("../write-backup", () => ({
	writeBackup: (zip: ZipWriter, options: WriteBackupOptions) => write.impl(zip, options),
}));

const { cancelBackup, deliverBackup, getBackupJob, resetBackup, startBackup, subscribeBackupJob } =
	await import("../index");

function memorySink() {
	const sink = {
		bytes: 0,
		closed: false,
		discarded: 0,
		delivered: 0,
		async write(chunk: Uint8Array) {
			sink.bytes += chunk.length;
		},
		async close() {
			sink.closed = true;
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

let sinks: ReturnType<typeof memorySink>[];
const deps = () => ({
	createSink: () => {
		const sink = memorySink();
		sinks.push(sink);
		return sink;
	},
	appVersion: async () => "1.0.0",
	now: () => new Date(2026, 10, 5, 23, 59),
});

beforeEach(async () => {
	sinks = [];
	write.impl = async (zip) => {
		await zip.add("manifest.json", "{}");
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
		expect(job).toMatchObject({ status: "done", fileName: "lesefluss-backup-2026-11-05.zip" });
		expect(job.status === "done" && job.bytes).toBe(sinks[0].bytes);
		expect(seen[0]).toBe("running");
		expect(sinks[0]).toMatchObject({ closed: true, delivered: 1, discarded: 0 });
		expect(await deliverBackup()).toBe(true);
		expect(sinks[0].delivered).toBe(2);
	});

	it("reports book progress while running", async () => {
		write.impl = async (_zip, options) => {
			options.onProgress?.({ book: 3, books: 10, bytes: 99 });
			expect(getBackupJob()).toEqual({
				status: "running",
				progress: { book: 3, books: 10, bytes: 99 },
			});
			return {};
		};
		await startBackup(deps());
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
});
