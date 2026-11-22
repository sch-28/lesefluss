import { useEffect } from "react";
import { useBookSync } from "@/contexts/book-sync-context";
import type { ReaderSession } from "./reader-session";

/** The BLE device paired to this book: each landed save goes to it, and its own moves come back. */
export function usePairedDevice(session: ReaderSession | null, bookId: string) {
	const { pushPosition, onDevicePositionUpdate } = useBookSync();

	useEffect(() => {
		if (!session) return;
		session.setOnWritten((word) => void pushPosition(bookId, word).catch(() => {}));
		return () => session.setOnWritten(null);
	}, [session, pushPosition, bookId]);

	useEffect(() => {
		if (!session) return;
		return onDevicePositionUpdate((id, word, rev) => {
			if (id === bookId) session.followDevice(word, rev);
		});
	}, [session, onDevicePositionUpdate, bookId]);
}
