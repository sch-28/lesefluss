import type { Settings } from "./db/schema";

type LaunchRoute =
	| { to: "/onboarding" }
	| { to: "/install" }
	| { to: "/tabs/library" }
	| { to: "/tabs/reader/$id"; bookId: string };

export type LaunchRouteDeps = {
	getLastReadBookId: () => Promise<string | null>;
	/** True when a deep link, auth callback or share started the app; that flow owns navigation. */
	launchHasIntent: () => Promise<boolean>;
	/** True for an iOS browser tab (not the Home Screen app) that has not dismissed the Add to Home Screen guide. */
	offerInstallGuide: () => boolean;
	/** The book the reader showed when the WebView renderer died and restarted the app, if any. */
	rendererRestartBookId: () => Promise<string | null>;
	/** False for a book that is gone or deleted since. */
	bookExists: (id: string) => Promise<boolean>;
};

/** Where a cold start at `/` lands. A failed lookup falls back to the library, never blocks launch. */
export async function resolveLaunchRoute(
	settings: Pick<Settings, "onboardingCompleted" | "autoOpenLastBook">,
	deps: LaunchRouteDeps,
): Promise<LaunchRoute> {
	if (!settings.onboardingCompleted) return { to: "/onboarding" };
	if (deps.offerInstallGuide()) return { to: "/install" };
	// A renderer death is no choice of the user's: the book comes back even with auto-open off.
	const restartBookId = await deps.rendererRestartBookId().catch(() => null);
	if (!settings.autoOpenLastBook && !restartBookId) return { to: "/tabs/library" };
	if (await deps.launchHasIntent().catch(() => false)) return { to: "/tabs/library" };
	if (restartBookId && (await deps.bookExists(restartBookId).catch(() => false))) {
		return { to: "/tabs/reader/$id", bookId: restartBookId };
	}
	if (!settings.autoOpenLastBook) return { to: "/tabs/library" };
	const bookId = await deps.getLastReadBookId().catch(() => null);
	return bookId ? { to: "/tabs/reader/$id", bookId } : { to: "/tabs/library" };
}
