import { PAIR_PATH } from "@lesefluss/core/pairing";
import { APP_CALLBACK_PATH } from "./mobile-callback";

// Pages whose fragment carries a secret: the app sign-in's hand-over code (LESE-272)
// and a device pairing code (LESE-364).
const SECRET_FRAGMENT_ROUTES: readonly string[] = [APP_CALLBACK_PATH, PAIR_PATH];

export function isAnalyticsOff(routeIds: readonly string[]): boolean {
	return routeIds.some((id) => SECRET_FRAGMENT_ROUTES.includes(id));
}

/** Reads the fragment and removes it from the tab's URL and history entry. */
export function takeFragment(
	location: Pick<Location, "hash" | "pathname">,
	history: Pick<History, "replaceState">,
): string {
	const fragment = location.hash;
	if (fragment) history.replaceState(null, "", location.pathname);
	return fragment;
}
