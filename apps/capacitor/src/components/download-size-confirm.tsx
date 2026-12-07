import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { formatBytes } from "@/utils/format-bytes";
import { ConfirmDialog } from "./confirm-dialog";

/** A download from here on asks first: it takes real room on a phone and a while on mobile data. */
export const LARGE_DOWNLOAD_BYTES = 1024 ** 3;

/** The known total of a set of files; `isPartial` when some size is unknown, so the total is a floor. */
export type DownloadTotal = { bytes: number; isPartial: boolean };

export function totalSize(sizes: readonly (number | null | undefined)[]): DownloadTotal {
	let bytes = 0;
	let isPartial = false;
	for (const size of sizes) {
		if (size == null) isPartial = true;
		else bytes += size;
	}
	return { bytes, isPartial };
}

/** "1.2 GB", or "at least 1.2 GB" when some size is unknown. */
export function sizeLabel(total: DownloadTotal): string {
	return total.isPartial ? `at least ${formatBytes(total.bytes)}` : formatBytes(total.bytes);
}

type Pending = { total: DownloadTotal; resolve: (ok: boolean) => void };

/**
 * Asks before a download above LARGE_DOWNLOAD_BYTES. `confirmSize` resolves true at once for a
 * smaller download; render `dialog` once in the page.
 */
export function useDownloadSizeConfirm(what: "books" | "book" = "books"): {
	confirmSize: (total: DownloadTotal) => Promise<boolean>;
	dialog: ReactNode;
} {
	const [pending, setPending] = useState<Pending | null>(null);
	const pendingRef = useRef<Pending | null>(null);
	// The dialog still shows its size while it animates closed.
	const lastTotal = useRef<DownloadTotal>({ bytes: 0, isPartial: false });
	if (pending) lastTotal.current = pending.total;

	const settle = useCallback((ok: boolean) => {
		const current = pendingRef.current;
		pendingRef.current = null;
		setPending(null);
		current?.resolve(ok);
	}, []);

	// A run waiting on the answer outlives the page; leaving it unanswered must not hang the run.
	useEffect(() => () => pendingRef.current?.resolve(false), []);

	const confirmSize = useCallback((total: DownloadTotal) => {
		if (total.bytes < LARGE_DOWNLOAD_BYTES) return Promise.resolve(true);
		pendingRef.current?.resolve(false);
		return new Promise<boolean>((resolve) => {
			const next = { total, resolve };
			pendingRef.current = next;
			setPending(next);
		});
	}, []);

	const label = sizeLabel(lastTotal.current);
	const dialog = (
		<ConfirmDialog
			open={pending !== null}
			onOpenChange={(open) => {
				if (!open) settle(false);
			}}
			title={`Download ${label}?`}
			description={`${what === "book" ? "This book is kept on this device and takes" : "These books are kept on this device and take"} ${label} of its space. On mobile data that is a lot to download.`}
			confirmLabel="Download"
			onConfirm={() => settle(true)}
		/>
	);
	return { confirmSize, dialog };
}
