import type { OriginalsBackend, PartWriter } from "../../originals/paths";

export function memoryStore(): OriginalsBackend & {
	files: Map<string, Uint8Array>;
	writes: number;
} {
	const files = new Map<string, Uint8Array>();
	let parts = 0;
	const store = {
		files,
		writes: 0,
		async has(name: string) {
			return files.has(name);
		},
		async write(name: string, bytes: ArrayBuffer) {
			files.set(name, new Uint8Array(bytes));
		},
		async read(name: string) {
			const bytes = files.get(name);
			if (!bytes) throw new Error("missing");
			return bytes.slice().buffer;
		},
		async remove(name: string) {
			files.delete(name);
		},
		async list() {
			return [...files.keys()].map((name) => ({ name, modifiedAt: 0 }));
		},
		async begin(): Promise<PartWriter> {
			const name = `incoming-${parts++}.part`;
			files.set(name, new Uint8Array(0));
			return {
				async append(chunk) {
					store.writes++;
					const old = files.get(name) ?? new Uint8Array(0);
					const next = new Uint8Array(old.byteLength + chunk.byteLength);
					next.set(old);
					next.set(chunk, old.byteLength);
					files.set(name, next);
				},
				async commit(to) {
					files.set(to, files.get(name) ?? new Uint8Array(0));
					files.delete(name);
				},
				async abort() {
					files.delete(name);
				},
			};
		},
		async size(name: string) {
			return files.get(name)?.byteLength ?? 0;
		},
		async readRange(name: string, offset: number, length: number) {
			const bytes = files.get(name)?.slice(offset, offset + length) ?? new Uint8Array(0);
			if (bytes.byteLength !== length) throw new Error("short read");
			return bytes;
		},
		async open(name: string) {
			const bytes = files.get(name) ?? new Uint8Array(0);
			return {
				size: bytes.byteLength,
				read: async (offset: number, length: number) => bytes.slice(offset, offset + length),
			};
		},
		async rename(from: string, to: string) {
			files.set(to, files.get(from) as Uint8Array);
			files.delete(from);
		},
	};
	return store;
}
