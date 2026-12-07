import { describe, expect, it, vi } from "vitest";
import type { StagedImport } from "../../services/book-import";
import type { PickedFile } from "../../services/book-import/sources/file-picker";
import { type IncomingDeps, importIncomingFiles } from "../import-incoming-files";

vi.mock("../../pages/library/import-errors", () => ({
	importErrorMessage: (err: unknown) => (err instanceof Error ? err.message : "failed"),
}));

const picked = (name: string) => ({ name }) as unknown as PickedFile;

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (err: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setup() {
	const pending: { file: PickedFile; result: ReturnType<typeof deferred<StagedImport>> }[] = [];
	const deps: IncomingDeps = {
		importShared: {
			mutateAsync: vi.fn((file: PickedFile) => {
				const result = deferred<StagedImport>();
				pending.push({ file, result });
				return result.promise;
			}),
			reset: vi.fn(),
		},
		showToast: vi.fn(),
		stage: vi.fn(),
	};
	return { deps, pending };
}

const flush = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("importIncomingFiles", () => {
	it("imports the files of a share one after another", async () => {
		const { deps, pending } = setup();
		const done = importIncomingFiles(
			["a.epub", "b.epub"].map((name) => ({
				name,
				toPicked: () => picked(name),
				release: vi.fn(),
			})),
			() => deps,
		);
		await flush();
		expect(pending.map((p) => p.file.name)).toEqual(["a.epub"]);

		pending[0]?.result.resolve({ title: "A" } as unknown as StagedImport);
		await flush();
		expect(pending.map((p) => p.file.name)).toEqual(["a.epub", "b.epub"]);

		pending[1]?.result.resolve({ title: "B" } as unknown as StagedImport);
		await done;
		expect(deps.stage).toHaveBeenCalledTimes(2);
	});

	it("waits for an earlier share before the next one starts", async () => {
		const { deps, pending } = setup();
		importIncomingFiles(
			[{ name: "a.pdf", toPicked: () => picked("a.pdf"), release: vi.fn() }],
			() => deps,
		);
		const second = importIncomingFiles(
			[{ name: "b.pdf", toPicked: () => picked("b.pdf"), release: vi.fn() }],
			() => deps,
		);
		await flush();
		expect(pending).toHaveLength(1);

		pending[0]?.result.reject(new Error("broken"));
		await flush();
		pending[1]?.result.resolve({} as StagedImport);
		await second;
		expect(pending.map((p) => p.file.name)).toEqual(["a.pdf", "b.pdf"]);
	});

	it("releases the copy and names the file when its import fails", async () => {
		const { deps, pending } = setup();
		const release = vi.fn();
		const done = importIncomingFiles(
			[{ name: "big.cbz", toPicked: () => picked("big.cbz"), release }],
			() => deps,
		);
		await flush();
		pending[0]?.result.reject(new Error("too large"));
		await done;
		expect(release).toHaveBeenCalledTimes(1);
		expect(deps.showToast).toHaveBeenCalledWith("big.cbz: too large", "warning");
		expect(deps.stage).not.toHaveBeenCalled();
	});

	it("keeps the copy while staged and releases it with the staged entry", async () => {
		const { deps, pending } = setup();
		const release = vi.fn();
		const ownCleanup = vi.fn();
		const done = importIncomingFiles(
			[{ name: "a.epub", toPicked: () => picked("a.epub"), release }],
			() => deps,
		);
		await flush();
		pending[0]?.result.resolve({ cleanup: ownCleanup } as unknown as StagedImport);
		await done;
		expect(release).not.toHaveBeenCalled();

		const staged = vi.mocked(deps.stage).mock.calls[0]?.[0];
		staged?.cleanup?.();
		expect(ownCleanup).toHaveBeenCalledTimes(1);
		expect(release).toHaveBeenCalledTimes(1);
	});

	it("a failing toPicked is a failed import, not a stuck queue", async () => {
		const { deps } = setup();
		const release = vi.fn();
		await importIncomingFiles(
			[
				{
					name: "x.cbz",
					toPicked: () => {
						throw new Error("FILE_TOO_LARGE");
					},
					release,
				},
			],
			() => deps,
		);
		expect(release).toHaveBeenCalledTimes(1);
		expect(deps.showToast).toHaveBeenCalledWith("x.cbz: FILE_TOO_LARGE", "warning");
	});
});
