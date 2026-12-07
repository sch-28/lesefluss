import { Browser } from "@capacitor/browser";
import { type AnyRouter, useRouter } from "@tanstack/react-router";
import { useEffect, useMemo } from "react";
import { toast } from "../../components/toast";
import { log } from "../../utils/log";
import { queries } from "../db/queries";
import { setPendingPairCode } from "../pairing/pending-code";
import { getLaunchUrls, onAppUrlOpen, receivesAppLinks } from "../platform/app-events";
import { parseDeepLink } from "./parse";
import { type PendingLink, setPendingLink, takePendingLink } from "./pending-link";

/** Navigates to a link's screen. At the first history entry the Social tab is put underneath first. */
export async function navigateToLink(router: AnyRouter, link: PendingLink): Promise<void> {
	if (!router.history.canGoBack()) {
		// Awaited: two navigations in one tick are batched and the replace is lost.
		await router.navigate({ to: "/tabs/social", replace: true });
	}
	switch (link.kind) {
		case "invite":
			await router.navigate({ to: "/tabs/social/invite/$token", params: { token: link.token } });
			return;
		case "inbox":
			await router.navigate({ to: "/tabs/social/inbox" });
			return;
		case "buddy-read":
			await router.navigate({
				to: "/tabs/social/buddy-read/$id",
				params: { id: link.buddyReadId },
			});
			return;
		case "buddy-read-discussion":
			await router.navigate({
				to: "/tabs/social/buddy-read-discussion/$id",
				params: { id: link.buddyReadId },
			});
			return;
	}
}

/** A buddy read that is gone by the time its link opens falls back to the inbox. */
export async function withGoneBuddyReadFallback(
	link: PendingLink,
	buddyReadExists: (buddyReadId: string) => Promise<boolean>,
): Promise<PendingLink> {
	if (link.kind !== "buddy-read" && link.kind !== "buddy-read-discussion") return link;
	return (await buddyReadExists(link.buddyReadId)) ? link : { kind: "inbox" };
}

/** Replays a stored link, if any. Returns whether one was found. */
export async function replayPendingLink(
	router: AnyRouter,
	buddyReadExists: (buddyReadId: string) => Promise<boolean>,
): Promise<boolean> {
	const link = await takePendingLink();
	if (!link) return false;
	await navigateToLink(router, await withGoneBuddyReadFallback(link, buddyReadExists));
	return true;
}

/** Cold-start `getLaunchUrl` and the first `appUrlOpen` can deliver one launch twice, a moment apart. */
const DUPLICATE_DELIVERY_WINDOW_MS = 2_000;

export type DeepLinkHandlerDeps = {
	router: AnyRouter;
	isOnboardingCompleted: () => Promise<boolean>;
	openInBrowser: (url: string) => Promise<void>;
	notify: (text: string) => void;
	now?: () => number;
};

/**
 * Turns an incoming URL into navigation. Pure apart from its deps, so the
 * decisions (ignore, browser, onboarding gate, navigate) are unit-testable
 * without Capacitor. Tokens are never logged.
 */
export function createDeepLinkHandler(deps: DeepLinkHandlerDeps): (url: string) => Promise<void> {
	const now = deps.now ?? Date.now;
	let lastDelivery: { url: string; at: number } | null = null;
	return async (url: string) => {
		const at = now();
		if (lastDelivery?.url === url && at - lastDelivery.at < DUPLICATE_DELIVERY_WINDOW_MS) return;
		lastDelivery = { url, at };
		// The custom-scheme auth callback has its own listener.
		if (!url.startsWith("https://")) return;
		const parsed = parseDeepLink(url);
		if (!parsed) return;
		if (parsed.kind === "unknown-claimed") {
			await deps.openInBrowser(parsed.url).catch(() => {});
			return;
		}
		if (parsed.kind === "pair") {
			// A pair code lives for minutes and is a secret: never a PendingLink, never stored or logged.
			if (!parsed.code) {
				deps.notify("This link to connect a device is incomplete. Scan the code again.");
				return;
			}
			if (!(await deps.isOnboardingCompleted())) {
				deps.notify("Sign in to Lesefluss first, then scan the code again.");
				return;
			}
			setPendingPairCode(parsed.code);
			await deps.router.navigate({ to: "/tabs/settings/storage" });
			return;
		}
		const link: PendingLink = { kind: "invite", token: parsed.token };
		if (!(await deps.isOnboardingCompleted())) {
			// Replayed once onboarding finishes.
			await setPendingLink(link);
			deps.router.navigate({ to: "/onboarding", replace: true });
			return;
		}
		await navigateToLink(deps.router, link);
	};
}

/** The one listener for links that open the app, mounted at the root: App Links on Android, lesefluss:// on the desktop. */
export function useDeepLinks(): void {
	const router = useRouter();
	const handleUrl = useMemo(
		() =>
			createDeepLinkHandler({
				router,
				isOnboardingCompleted: async () => (await queries.getSettings()).onboardingCompleted,
				openInBrowser: (url) => Browser.open({ url }),
				notify: (text) => toast.info(text),
			}),
		[router],
	);

	useEffect(() => {
		if (!receivesAppLinks()) return;
		let cancelled = false;
		const unsubscribe = onAppUrlOpen((url) => void handleUrl(url));
		getLaunchUrls()
			.then((urls) => {
				if (cancelled) return;
				for (const url of urls) void handleUrl(url);
			})
			.catch((err) => log.warn("deep-links", "getLaunchUrls failed:", err));
		return () => {
			cancelled = true;
			unsubscribe();
		};
	}, [handleUrl]);
}
