type PositionFlush = () => Promise<unknown> | unknown;

const flushes = new Set<PositionFlush>();

/** An open reader hands its unsaved word to the shared position writer when asked. */
export function registerPositionFlush(flush: PositionFlush): () => void {
	flushes.add(flush);
	return () => flushes.delete(flush);
}

/** Never rejects and never waits longer than `timeoutMs`: callers flush on the way out. */
export async function flushOpenPositions(timeoutMs: number): Promise<void> {
	const all = Promise.allSettled([...flushes].map(async (flush) => flush()));
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, timeoutMs);
	});
	await Promise.race([all, timeout]);
	clearTimeout(timer);
}
