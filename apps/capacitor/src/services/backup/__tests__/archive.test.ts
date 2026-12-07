// @vitest-environment node
import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { type ArchiveRequest, base64Output, createArchiveSession } from "../archive";
import { type ArchiveChannel, BackupArchive } from "../archive-client";

const decode = (pieces: string[]) => Buffer.concat(pieces.map((p) => Buffer.from(p, "base64")));
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);

async function runSession(format: "file" | "base64", requests: ArchiveRequest[]) {
	const handle = createArchiveSession();
	const pieces: string[] = [];
	let file: Blob | undefined;
	let bytes = 0;
	for (const request of [
		{ type: "open", fileName: "b.zip", format, modified: 0 } as const,
		...requests,
		{ type: "finish" } as const,
	]) {
		const reply = await handle(request);
		pieces.push(...reply.pieces);
		file = reply.file ?? file;
		bytes = reply.bytes;
	}
	return { pieces, file, bytes };
}

const entries: ArchiveRequest[] = [
	{
		type: "add",
		path: "data/books.json",
		payload: { kind: "json", value: [{ id: "ü" }] },
		compress: true,
	},
	{ type: "add", path: "manifest.json", payload: { kind: "text", value: "{}" }, compress: false },
	{
		type: "add",
		path: "books/b1/images/0.png",
		payload: { kind: "dataUrl", value: `data:image/png;base64,${PNG.toString("base64")}` },
		compress: false,
	},
	{
		type: "add",
		path: "books/b1/original.epub",
		payload: { kind: "bytes", value: new Uint8Array([1, 2]) },
		compress: false,
	},
];

async function expectEntries(zip: JSZip) {
	expect(JSON.parse((await zip.file("data/books.json")?.async("string")) ?? "")).toEqual([
		{ id: "ü" },
	]);
	expect(await zip.file("manifest.json")?.async("string")).toBe("{}");
	expect(Buffer.from((await zip.file("books/b1/images/0.png")?.async("uint8array")) ?? [])).toEqual(
		PNG,
	);
	expect([...((await zip.file("books/b1/original.epub")?.async("uint8array")) ?? [])]).toEqual([
		1, 2,
	]);
}

describe("archive session", () => {
	it("ends as one file holding every entry, its payloads decoded", async () => {
		const { file, pieces, bytes } = await runSession("file", entries);
		expect(pieces).toEqual([]);
		expect(file?.size).toBe(bytes);
		await expectEntries(
			await JSZip.loadAsync(await (file as Blob).arrayBuffer(), { checkCRC32: true }),
		);
	});

	it("ends as base64 pieces that decode back into the same archive", async () => {
		const { file, pieces, bytes } = await runSession("base64", entries);
		expect(file).toBeUndefined();
		const zip = decode(pieces);
		expect(zip.length).toBe(bytes);
		await expectEntries(await JSZip.loadAsync(zip, { checkCRC32: true }));
	});

	it("refuses entries before it is opened and after an abort", async () => {
		const handle = createArchiveSession();
		const add: ArchiveRequest = {
			type: "add",
			path: "a",
			payload: { kind: "text", value: "" },
			compress: false,
		};
		await expect(handle(add)).rejects.toThrow("not open");
		await handle({ type: "open", fileName: "b.zip", format: "file", modified: 0 });
		await handle({ type: "abort" });
		await expect(handle(add)).rejects.toThrow("not open");
	});
});

describe("base64 output", () => {
	it("emits full pieces without interior padding as bytes arrive, the tail on close", async () => {
		const out = base64Output(6);
		const bytes = new Uint8Array(16).map((_, i) => i * 13);
		out.write(bytes.subarray(0, 4));
		expect(out.drain()).toEqual([]);
		out.write(bytes.subarray(4));
		const full = out.drain();
		expect(full).toHaveLength(2);
		for (const piece of full) expect(piece).not.toContain("=");
		await out.close();
		const tail = out.drain();
		expect(tail).toHaveLength(1);
		expect(decode([...full, ...tail])).toEqual(Buffer.from(bytes));
	});
});

describe("BackupArchive", () => {
	function recordingChannel() {
		const sent: { request: ArchiveRequest; transfer?: Transferable[] }[] = [];
		const channel: ArchiveChannel = {
			request: async (request, transfer) => {
				sent.push({ request, transfer });
				return { bytes: sent.length * 10, pieces: [`p${sent.length}`] };
			},
			close: () => {},
		};
		return { channel, sent };
	}
	const sink = () => {
		const appended: string[] = [];
		return {
			format: "base64" as const,
			appended,
			append: async (pieces: string[]) => {
				appended.push(...pieces);
			},
			close: vi.fn(async () => {}),
		};
	};

	it("moves an original's buffer to the worker instead of copying it", async () => {
		const { channel, sent } = recordingChannel();
		const archive = new BackupArchive(channel, sink());
		const bytes = new Uint8Array(8);
		await archive.add("o.epub", { kind: "bytes", value: bytes });
		await archive.add("m.json", { kind: "text", value: "{}" }, true);
		expect(sent[0].transfer).toEqual([bytes.buffer]);
		expect(sent[1].transfer).toEqual([]);
		expect(sent[1].request).toMatchObject({ type: "add", path: "m.json", compress: true });
	});

	it("passes every reply's pieces to the sink in order and tracks the size", async () => {
		const { channel } = recordingChannel();
		const target = sink();
		const archive = new BackupArchive(channel, target);
		await archive.open("b.zip", new Date(0));
		await archive.add("a", { kind: "text", value: "" });
		expect(await archive.finish()).toBe(30);
		expect(target.appended).toEqual(["p1", "p2", "p3"]);
		expect(target.close).toHaveBeenCalledOnce();
		expect(archive.bytesWritten).toBe(30);
	});

	it("sends nothing once cancelled", async () => {
		const { channel, sent } = recordingChannel();
		const controller = new AbortController();
		const archive = new BackupArchive(channel, sink(), controller.signal);
		controller.abort();
		await expect(archive.add("a", { kind: "text", value: "" })).rejects.toThrow();
		await expect(archive.finish()).rejects.toThrow();
		expect(sent).toEqual([]);
	});
});

describe("archive worker", () => {
	it("answers each request by id, with the reply or the error", async () => {
		const posted: unknown[] = [];
		const scope: {
			onmessage?: (event: MessageEvent) => Promise<void>;
			postMessage: (m: unknown) => void;
		} = {
			postMessage: (m) => posted.push(m),
		};
		vi.stubGlobal("self", scope);
		await import("../archive.worker");
		const send = (id: number, request: ArchiveRequest) =>
			scope.onmessage?.({ data: { id, request } } as MessageEvent);
		await send(1, {
			type: "add",
			path: "a",
			payload: { kind: "text", value: "" },
			compress: false,
		});
		await send(2, { type: "open", fileName: "b.zip", format: "base64", modified: 0 });
		expect(posted).toEqual([
			{ id: 1, error: "Archive is not open" },
			{ id: 2, reply: { bytes: 0, pieces: [], file: undefined } },
		]);
		vi.unstubAllGlobals();
	});
});
