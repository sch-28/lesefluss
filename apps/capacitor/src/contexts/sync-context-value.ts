import { createContext, useContext } from "react";

export interface SyncContextType {
	isLoggedIn: boolean;
	/** False until the stored session has been checked; `isLoggedIn` is not meaningful before. */
	isSessionResolved: boolean;
	userEmail: string | null;
	isSyncing: boolean;
	lastSynced: number | null;
	syncError: string | null;
	logout: () => Promise<void>;
	syncNow: () => Promise<void>;
	/** Native only. Rejects with a `PasswordSignInError`; the caller shows its message. */
	signInWithPassword: (email: string, password: string) => Promise<void>;
	/** Native only. Finishes a sign-in whose session token arrived some other way (device link). */
	signInWithSessionToken: (token: string) => Promise<void>;
	/** Native only. Redeems the code the browser's hand-over page shows; rejects with a `PastedCodeError`. */
	signInWithCode: (pasted: string) => Promise<void>;
}

export const SyncContext = createContext<SyncContextType | null>(null);

export function useSyncContext(): SyncContextType {
	const ctx = useContext(SyncContext);
	if (!ctx) throw new Error("useSyncContext must be used within SyncProvider");
	return ctx;
}
