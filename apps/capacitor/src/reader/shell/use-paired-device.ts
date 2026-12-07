import { useEffect } from "react";
import { useBookSync } from "@/contexts/book-sync-context";
import { exposeBookDevicePosition } from "@/test-hooks/device-position";
import type { ReaderSession } from "./reader-session";
import type { ViewKind } from "./view-kind";

/** The BLE device paired to this book: each landed save goes to it, and its own moves come back. */
export function usePairedDevice(session: ReaderSession<ViewKind> | null, bookId: string) {
	const { pushPosition, onDevicePositionUpdate } = useBookSync();

	useEffect(() => {
		if (!session) return;
		return session.onWritten((word) => void pushPosition(bookId, word).catch(() => {}));
	}, [session, pushPosition, bookId]);

	useEffect(() => {
		if (!session) return;
		return onDevicePositionUpdate((id, word, rev) => {
			if (id === bookId) session.followDevice(word, rev);
		});
	}, [session, onDevicePositionUpdate, bookId]);

	useEffect(() => {
		if (!import.meta.env.DEV || !session) return;
		return exposeBookDevicePosition(bookId, (word, rev) => session.followDevice(word, rev));
	}, [session, bookId]);
}
