import type { AnyRouter, NavigateOptions } from "@tanstack/react-router";
import { resolveBack } from "./resolve-back";

/**
 * Without history (a deep link, a reload) Back goes where Android back goes. Through
 * router.navigate, which keeps the web build's /app basepath (LESE-20).
 */
export function goBack(router: AnyRouter, backTo: NavigateOptions["to"] | undefined) {
	if (router.history.canGoBack()) {
		router.history.back();
		return;
	}
	if (backTo) {
		void router.navigate({ to: backTo, replace: true });
		return;
	}
	const { pathname, searchStr } = router.state.location;
	const action = resolveBack(pathname, searchStr, false);
	if (action.kind === "replace") void router.navigate({ href: action.to, replace: true });
}
