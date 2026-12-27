import { useBLE } from "@/contexts/ble-context";
import { useSyncContext } from "@/contexts/sync-context";

/** The library's refresh action: "Sync" when there is something to sync with, else "Check folders". */
export function useLibraryRefreshLabel(): "Sync" | "Check folders" {
	const { isLoggedIn } = useSyncContext();
	const { isConnected } = useBLE();
	return isConnected || isLoggedIn ? "Sync" : "Check folders";
}

export function watchCheckWhen(refreshLabel: string): string {
	return `when the app opens or you tap ${refreshLabel} in the library`;
}
