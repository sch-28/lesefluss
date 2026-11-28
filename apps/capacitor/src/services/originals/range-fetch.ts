const READ_TIMEOUT_MS = 60_000;

/**
 * One range of a file at `url` (Android's WebView local server, the desktop's
 * original://): an explicit `bytes=a-b` range, read up to `length`, then cancel.
 * Never HEAD and never a suffix range: Android's local server buffers the whole
 * file for either (spike 262 E1).
 * The answer must name the range asked for and, when `size` is given, that
 * file size, so a read never hands back bytes of the wrong place or file.
 */
export async function fetchRange(
	url: string,
	offset: number,
	length: number,
	{ size, signal }: { size?: number; signal?: AbortSignal } = {},
): Promise<Uint8Array> {
	const out = new Uint8Array(length);
	if (length === 0) return out;
	const controller = new AbortController();
	const stop = () => controller.abort();
	const timer = setTimeout(stop, READ_TIMEOUT_MS);
	if (signal?.aborted) stop();
	signal?.addEventListener("abort", stop, { once: true });
	try {
		const res = await fetch(url, {
			headers: { Range: `bytes=${offset}-${offset + length - 1}` },
			signal: controller.signal,
		});
		if (res.status !== 206 || !res.body || !isRangeOf(res, offset, size)) {
			await res.body?.cancel().catch(() => {});
			throw new Error("FILE_READ_FAILED");
		}
		const reader = res.body.getReader();
		let filled = 0;
		try {
			while (filled < length) {
				const { done, value } = await reader.read();
				if (done) break;
				const take = Math.min(value.byteLength, length - filled);
				out.set(value.subarray(0, take), filled);
				filled += take;
			}
		} finally {
			await reader.cancel().catch(() => {});
		}
		if (filled < length) throw new Error("FILE_READ_FAILED");
		return out;
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", stop);
	}
}

function isRangeOf(res: Response, offset: number, size: number | undefined): boolean {
	const match = /^bytes (\d+)-\d+\/(\d+)$/.exec(res.headers.get("Content-Range")?.trim() ?? "");
	if (!match) return false;
	return Number(match[1]) === offset && (size === undefined || Number(match[2]) === size);
}
