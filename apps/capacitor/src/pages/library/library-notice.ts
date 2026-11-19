/**
 * The one notice the library shows: the local-storage warning, then the books
 * this build cannot open, then the web-limits line. The update hint returns
 * once more books are withheld than when it was dismissed.
 */
export function libraryNotice(state: {
	isSubPage: boolean;
	isWebBuild: boolean;
	isWeb: boolean;
	isLoggedIn: boolean;
	isLocalNoticeDismissed: boolean;
	withheldBookCount: number;
	dismissedWithheldCount: number;
}): "local-storage" | "app-update" | "web-limits" | null {
	if (state.isSubPage) return null;
	if (state.isWebBuild && !state.isLoggedIn && !state.isLocalNoticeDismissed)
		return "local-storage";
	if (state.isLoggedIn && state.withheldBookCount > state.dismissedWithheldCount)
		return "app-update";
	return state.isWeb ? "web-limits" : null;
}
