import { createSha256 } from "./paths";

export type CopyRequest =
	| { kind: "copy"; file: Blob; handle: FileSystemFileHandle; maxBytes: number }
	| { kind: "cancel" };
export type CopyResponse =
	| { kind: "progress"; bytes: number }
	| { kind: "done"; sha256: string; size: number }
	| { kind: "cancelled" }
	| {
			kind: "failed";
			code: "UNSUPPORTED" | "FILE_READ_FAILED" | "STORAGE_FULL" | "FILE_TOO_LARGE";
	  };

type SyncHandle = {
	write(data: Uint8Array, options: { at: number }): number;
	flush(): void;
	close(): void;
};

const PROGRESS_EVERY_BYTES = 8 * 1024 * 1024;
let isCancelled = false;
const post = (response: CopyResponse) => self.postMessage(response);

async function copy(
	file: Blob,
	handle: FileSystemFileHandle,
	maxBytes: number,
): Promise<CopyResponse> {
	const open = (handle as { createSyncAccessHandle?: () => Promise<SyncHandle> })
		.createSyncAccessHandle;
	if (typeof open !== "function") return { kind: "failed", code: "UNSUPPORTED" };
	const sync = await open.call(handle);
	try {
		const hasher = createSha256();
		const reader = file.stream().getReader();
		let size = 0;
		let reported = 0;
		for (;;) {
			if (isCancelled) {
				await reader.cancel().catch(() => {});
				return { kind: "cancelled" };
			}
			const { done, value } = await reader.read();
			if (done) break;
			if (size + value.byteLength > maxBytes) {
				await reader.cancel().catch(() => {});
				return { kind: "failed", code: "FILE_TOO_LARGE" };
			}
			hasher.update(value);
			let written = 0;
			while (written < value.byteLength) {
				written += sync.write(value.subarray(written), { at: size + written });
			}
			size += value.byteLength;
			if (size - reported >= PROGRESS_EVERY_BYTES) {
				reported = size;
				post({ kind: "progress", bytes: size });
			}
		}
		sync.flush();
		return { kind: "done", sha256: hasher.hex(), size };
	} catch (err) {
		const isFull = (err as DOMException | null)?.name === "QuotaExceededError";
		return { kind: "failed", code: isFull ? "STORAGE_FULL" : "FILE_READ_FAILED" };
	} finally {
		sync.close();
	}
}

self.onmessage = async (event: MessageEvent<CopyRequest>) => {
	if (event.data.kind === "cancel") {
		isCancelled = true;
		return;
	}
	try {
		post(await copy(event.data.file, event.data.handle, event.data.maxBytes));
	} catch {
		post({ kind: "failed", code: "FILE_READ_FAILED" });
	}
};
