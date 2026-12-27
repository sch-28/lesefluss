import { BusyLabel } from "@lesefluss/ui/busy-label";
import { CloudOff } from "lucide-react";
import { useEffect, useState } from "react";
import { NoticeAction, NoticeBar } from "../../components/notice-bar";
import { useIsOnline } from "../../services/social/cache";
import {
	dismissSyncFailing,
	isSyncFailing,
	STALE_AFTER_MS,
	useSyncHealth,
} from "../../services/sync/sync-health";
import { formatSince } from "../../utils/date-utils";

export function useSyncFailingNotice(isLoggedIn: boolean) {
	const health = useSyncHealth();
	const isOnline = useIsOnline();
	const [now, setNow] = useState(Date.now);
	const isFailing = isSyncFailing(health, now);
	// One failure shows once the last good sync turns stale, which no sync event marks.
	const staleAt =
		health.failures > 0 && !isFailing && health.lastSyncedAt !== null
			? health.lastSyncedAt + STALE_AFTER_MS
			: null;
	useEffect(() => {
		if (staleAt === null) return;
		const timer = setTimeout(() => setNow(Date.now()), Math.max(0, staleAt - Date.now()) + 1);
		return () => clearTimeout(timer);
	}, [staleAt]);
	return {
		isShown: isLoggedIn && isOnline && !health.isDismissed && isFailing,
		lastSyncedAt: health.lastSyncedAt,
		dismiss: dismissSyncFailing,
	};
}

export function SyncFailingNotice({
	lastSyncedAt,
	isSyncing,
	onRetry,
	onDismiss,
}: {
	lastSyncedAt: number | null;
	isSyncing: boolean;
	onRetry: () => void;
	onDismiss: () => void;
}) {
	return (
		<NoticeBar
			role="status"
			icon={<CloudOff className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
			onDismiss={onDismiss}
		>
			{lastSyncedAt === null ? "Not synced yet" : `Not synced since ${formatSince(lastSyncedAt)}`}
			{" · "}
			<NoticeAction onClick={onRetry} disabled={isSyncing}>
				<BusyLabel isBusy={isSyncing} label="Retry" busyLabel="Retrying…" />
			</NoticeAction>
		</NoticeBar>
	);
}
