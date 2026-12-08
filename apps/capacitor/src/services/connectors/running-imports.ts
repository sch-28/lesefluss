type Running = { connectorId: string; controller: AbortController; settled: Promise<unknown> };

const running = new Set<Running>();

/** The reason a stopped run's signal carries: its done books join no collection. */
const IMPORT_STOPPED = "IMPORT_STOPPED";

/** Runs one import of `connectorId` so stopImports can abort it; the caller's `signal` aborts it too. */
export function trackImport<T>(
	connectorId: string,
	signal: AbortSignal | undefined,
	run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	const follow = () => controller.abort(signal?.reason);
	if (signal?.aborted) follow();
	else signal?.addEventListener("abort", follow, { once: true });
	const settled = run(controller.signal);
	const entry: Running = { connectorId, controller, settled };
	running.add(entry);
	return settled.finally(() => {
		running.delete(entry);
		signal?.removeEventListener("abort", follow);
	});
}

export const wasStopped = (signal: AbortSignal | undefined): boolean =>
	signal?.aborted === true && signal.reason === IMPORT_STOPPED;

/**
 * Stops the imports of one connection, or all, and resolves once none of them can write.
 * Imports outlive their page, so whatever empties the library or ends the account awaits this first.
 */
export async function stopImports(connectorId?: string): Promise<void> {
	const stopping = [...running].filter((r) => !connectorId || r.connectorId === connectorId);
	for (const r of stopping) r.controller.abort(IMPORT_STOPPED);
	await Promise.allSettled(stopping.map((r) => r.settled));
}
