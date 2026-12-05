import type { PairCode } from "@lesefluss/core/pairing";

// In memory only: a pairing code must never reach Preferences or the pending-link store.
let pending: PairCode | null = null;
const listeners = new Set<() => void>();

export function setPendingPairCode(code: PairCode): void {
	pending = code;
	for (const listener of listeners) listener();
}

export function takePendingPairCode(): PairCode | null {
	const code = pending;
	pending = null;
	return code;
}

/** For a storage page that is already open when a link arrives. */
export function onPendingPairCode(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}
