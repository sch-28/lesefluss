/**
 * The one notice the library shows: the local-storage warning, then a sync
 * server too old to sync with, then syncs that keep failing, then the books
 * this build cannot open, then the web-limits line. The update hint returns
 * once a book is withheld that it was not dismissed for.
 */
export function libraryNotice(state: {
	isSubPage: boolean;
	isWebBuild: boolean;
	isBrowser: boolean;
	isLoggedIn: boolean;
	isLocalNoticeDismissed: boolean;
	hasNewWithheld: boolean;
	isServerOlder: boolean;
	isSyncFailing: boolean;
}): "local-storage" | "server-older" | "sync-failing" | "app-update" | "web-limits" | null {
	if (state.isSubPage) return null;
	if (state.isWebBuild && !state.isLoggedIn && !state.isLocalNoticeDismissed)
		return "local-storage";
	if (state.isServerOlder) return "server-older";
	if (state.isSyncFailing) return "sync-failing";
	if (state.hasNewWithheld) return "app-update";
	return state.isBrowser ? "web-limits" : null;
}

/** An empty library whose account holds books only a newer build opens: the empty state says so instead of the notice. */
export function isWithheldOnlyLibrary(state: {
	isEmptyLibrary: boolean;
	isSubPage: boolean;
	withheldBookCount: number;
}): boolean {
	return state.isEmptyLibrary && !state.isSubPage && state.withheldBookCount > 0;
}
