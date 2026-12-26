import { DICTIONARY_LIMITS, DictionaryError } from "./errors";

const BLOCK = 512;
const MAX_HEADER_NAME_BYTES = 64 * 1024;

export type TarSink = (chunk: Uint8Array) => Promise<void> | void;
/** Called per regular file; a sink takes its bytes, null skips them. */
export type TarVisitor = (name: string, size: number) => Promise<TarSink | null> | TarSink | null;

const damaged = () => new DictionaryError("ARCHIVE_DAMAGED");

/** Buffers a byte stream so a reader can ask for exact lengths. */
class Chunks {
	private buffered: Uint8Array[] = [];
	private length = 0;
	private total = 0;

	constructor(private readonly reader: ReadableStreamDefaultReader<Uint8Array>) {}

	private async fill(): Promise<boolean> {
		let next: ReadableStreamReadResult<Uint8Array>;
		try {
			next = await this.reader.read();
		} catch {
			throw damaged();
		}
		if (next.done) return false;
		this.total += next.value.byteLength;
		if (this.total > DICTIONARY_LIMITS.archiveInflatedBytes) throw new DictionaryError("TOO_LARGE");
		this.buffered.push(next.value);
		this.length += next.value.byteLength;
		return true;
	}

	/** Up to `max` bytes, at least one unless the stream ended. */
	async some(max: number): Promise<Uint8Array | null> {
		if (this.length === 0 && !(await this.fill())) return null;
		const first = this.buffered[0] as Uint8Array;
		if (first.byteLength <= max) {
			this.buffered.shift();
			this.length -= first.byteLength;
			return first;
		}
		this.buffered[0] = first.subarray(max);
		this.length -= max;
		return first.subarray(0, max);
	}

	/** Exactly `n` bytes, or null when the stream ends before any. */
	async exact(n: number): Promise<Uint8Array | null> {
		while (this.length < n) if (!(await this.fill())) break;
		if (this.length === 0) return null;
		if (this.length < n) throw damaged();
		const out = new Uint8Array(n);
		let filled = 0;
		while (filled < n) {
			const part = (await this.some(n - filled)) as Uint8Array;
			out.set(part, filled);
			filled += part.byteLength;
		}
		return out;
	}
}

const latin1 = new TextDecoder("latin1");
const utf8 = new TextDecoder("utf-8");

function field(header: Uint8Array, at: number, length: number): string {
	const bytes = header.subarray(at, at + length);
	const end = bytes.indexOf(0);
	return utf8.decode(end < 0 ? bytes : bytes.subarray(0, end));
}

function octal(header: Uint8Array, at: number, length: number): number {
	// GNU base-256 sizes start with 0x80: only files past 8 GiB use them.
	if ((header[at] ?? 0) & 0x80) throw new DictionaryError("TOO_LARGE");
	const text = latin1
		.decode(header.subarray(at, at + length))
		.replace(/[\0 ]+$/, "")
		.trim();
	if (text === "") return 0;
	if (!/^[0-7]+$/.test(text)) throw damaged();
	return Number.parseInt(text, 8);
}

function checksumMatches(header: Uint8Array): boolean {
	let sum = 0;
	for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
	return sum === octal(header, 148, 8);
}

function paxPath(body: Uint8Array): string | null {
	const text = utf8.decode(body);
	for (const record of text.split("\n")) {
		const match = /^\d+ path=(.*)$/.exec(record);
		if (match) return match[1] ?? null;
	}
	return null;
}

/**
 * Walks a tar stream once, handing each regular file to `visit`. Every size is
 * the archive's own claim, so the total read is capped and a header whose
 * checksum fails ends the walk as damage.
 */
export async function readTar(
	stream: ReadableStream<Uint8Array>,
	visit: TarVisitor,
): Promise<void> {
	const reader = stream.getReader();
	const chunks = new Chunks(reader);
	let longName: string | null = null;
	let entries = 0;
	try {
		for (;;) {
			const header = await chunks.exact(BLOCK);
			if (!header || header.every((b) => b === 0)) return;
			if (!checksumMatches(header)) throw damaged();
			if (++entries > DICTIONARY_LIMITS.archiveEntries) throw damaged();
			const size = octal(header, 124, 12);
			const type = String.fromCharCode(header[156] ?? 0);
			const isUstar = latin1.decode(header.subarray(257, 262)) === "ustar";
			const prefix = isUstar ? field(header, 345, 155) : "";
			const name =
				longName ?? (prefix ? `${prefix}/${field(header, 0, 100)}` : field(header, 0, 100));
			longName = null;
			const padded = Math.ceil(size / BLOCK) * BLOCK;

			if (type === "L" || type === "x") {
				if (size > MAX_HEADER_NAME_BYTES) throw damaged();
				const body = (await chunks.exact(padded)) ?? new Uint8Array(0);
				const bytes = body.subarray(0, size);
				longName = type === "L" ? field(bytes, 0, size) : paxPath(bytes);
				continue;
			}

			const isFile = type === "0" || type === "\0" || type === "7";
			const sink = isFile ? await visit(name, size) : null;
			let left = padded;
			let body = size;
			while (left > 0) {
				const part = await chunks.some(left);
				if (!part) throw damaged();
				left -= part.byteLength;
				if (sink && body > 0) {
					const take = part.subarray(0, Math.min(body, part.byteLength));
					body -= take.byteLength;
					await sink(take);
				}
			}
		}
	} finally {
		void reader.cancel().catch(() => undefined);
	}
}
