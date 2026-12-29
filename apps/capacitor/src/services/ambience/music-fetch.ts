import { z } from "zod";
import { isOnlineNow } from "../../utils/reconnect";
import { anySignal, withDeadline } from "../authed-fetch";
import { CATALOG_URL } from "../catalog/client";
import type { PianoPiece } from "./pieces";

export type MusicErrorKind = "needs-connection" | "unavailable" | "not-enough-space" | "failed";

export class MusicError extends Error {
	constructor(readonly kind: MusicErrorKind) {
		super(kind);
		this.name = "MusicError";
	}
}

/** To fetch a server that is down looks like a lost connection; the device knows whether it has one. */
const noAnswer = () => new MusicError(isOnlineNow() ? "unavailable" : "needs-connection");

const INDEX_TIMEOUT_MS = 10_000;
/** A body that sends no byte for this long counts as a lost connection. */
export const STALL_TIMEOUT_MS = 30_000;

const indexAnswer = z.object({
	files: z.array(z.string()),
	withdrawn: z.array(z.string()),
});

/** What the catalog serves now, and the piece ids it took back. */
export type MusicIndex = { served: ReadonlySet<string>; withdrawnIds: ReadonlySet<string> };

async function request(path: string, signal: AbortSignal): Promise<Response> {
	let res: Response;
	try {
		// The pieces are kept as files; a cached copy would hold them twice and repeat a damaged answer.
		res = await fetch(`${CATALOG_URL}/music/${path}`, {
			signal,
			cache: "no-store",
			credentials: "omit",
		});
	} catch {
		throw noAnswer();
	}
	if (res.ok) return res;
	await res.body?.cancel().catch(() => {});
	throw new MusicError("failed");
}

export async function fetchMusicIndex(signal?: AbortSignal): Promise<MusicIndex> {
	if (!CATALOG_URL) throw new MusicError("failed");
	const res = await request("index.json", withDeadline(signal, INDEX_TIMEOUT_MS));
	let text: string;
	try {
		text = await res.text();
	} catch {
		throw noAnswer();
	}
	try {
		const { files, withdrawn } = indexAnswer.parse(JSON.parse(text));
		return {
			served: new Set(files),
			withdrawnIds: new Set(withdrawn),
		};
	} catch {
		throw new MusicError("failed");
	}
}

/** The bytes of one piece as they arrive; throws a `MusicError` when they stop early or run over. */
export async function* fetchPiece(
	piece: PianoPiece,
	signal: AbortSignal,
	onBytes: (received: number) => void,
): AsyncGenerator<Uint8Array> {
	const stall = new AbortController();
	const orStall = async <T>(step: Promise<T>): Promise<T> => {
		const timer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS);
		try {
			return await step;
		} finally {
			clearTimeout(timer);
		}
	};
	const either = anySignal([signal, stall.signal]);
	const res = await orStall(request(`${piece.hash}.mp3`, either));
	const reader = res.body?.getReader();
	if (!reader) throw new MusicError("failed");
	let received = 0;
	try {
		for (;;) {
			const { done, value } = await orStall(reader.read()).catch(() => {
				throw noAnswer();
			});
			if (signal.aborted) throw noAnswer();
			if (done) break;
			received += value.byteLength;
			if (received > piece.bytes) throw new MusicError("failed");
			yield value;
			onBytes(received);
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
	if (received < piece.bytes) throw noAnswer();
}
