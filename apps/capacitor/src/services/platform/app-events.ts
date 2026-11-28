import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { log } from "../../utils/log";
import { type DesktopDeepLink, getDesktopBridge } from "../desktop";

// App lifecycle events for every shell: Capacitor's App plugin on Android (and the
// web, where it never opens a link), the desktop shell's bridge in the desktop app.

type Unsubscribe = () => void;

/** Whether links open the app: Android App Links, lesefluss:// on the desktop. */
export function receivesAppLinks(): boolean {
	return Capacitor.isNativePlatform() || getDesktopBridge() !== null;
}

/** Each link that reaches the running app. */
export function onAppUrlOpen(handler: (url: string) => void): Unsubscribe {
	const deepLink = getDesktopBridge()?.deepLink;
	if (deepLink) return subscribeDesktopLinks(deepLink, handler);
	return capacitorListener(
		CapacitorApp.addListener("appUrlOpen", ({ url }) => handler(url)),
		"appUrlOpen",
	);
}

/** The links that started the app; the same list on every call, as Android's getLaunchUrl. */
export async function getLaunchUrls(): Promise<string[]> {
	const deepLink = getDesktopBridge()?.deepLink;
	if (deepLink) return desktopLinks(deepLink).launch;
	const result = await CapacitorApp.getLaunchUrl();
	return result?.url ? [result.url] : [];
}

/** The app comes back to the foreground: Android's resume, the desktop window regaining focus. */
export function onResume(handler: () => void): Unsubscribe {
	if (getDesktopBridge()) return onWindowRefocus(handler);
	return capacitorListener(CapacitorApp.addListener("resume", handler), "resume");
}

function capacitorListener(added: Promise<PluginListenerHandle>, label: string): Unsubscribe {
	let isRemoved = false;
	let handle: PluginListenerHandle | undefined;
	added
		.then((h) => {
			if (isRemoved) void h.remove();
			else handle = h;
		})
		.catch((err) => log.warn("app-events", `${label} listener failed:`, err));
	return () => {
		isRemoved = true;
		void handle?.remove();
	};
}

type DesktopLinks = { launch: Promise<string[]>; listeners: Set<(url: string) => void> };

let shared: DesktopLinks | null = null;

/**
 * One subscription to the shell for the page's life. Links that arrive before the
 * launch list is known join it rather than going to listeners, so each link
 * reaches every handler once: through getLaunchUrls or through onAppUrlOpen.
 */
function desktopLinks(deepLink: DesktopDeepLink): DesktopLinks {
	if (shared) return shared;
	const listeners = new Set<(url: string) => void>();
	const early: string[] = [];
	let isLaunchKnown = false;
	deepLink.onOpenUrl((urls) => {
		if (!isLaunchKnown) {
			early.push(...urls);
			return;
		}
		for (const url of urls) for (const listener of [...listeners]) listener(url);
	});
	const launch = deepLink
		.getCurrent()
		.catch((err: unknown) => {
			log.warn("app-events", "could not read the launch links:", err);
			return [] as string[];
		})
		.then((current) => {
			isLaunchKnown = true;
			return [...current, ...early];
		});
	shared = { launch, listeners };
	return shared;
}

function subscribeDesktopLinks(deepLink: DesktopDeepLink, handler: (url: string) => void) {
	const { listeners } = desktopLinks(deepLink);
	const listener = (url: string) => handler(url);
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/**
 * A computer switches windows far more often than a phone backgrounds an app, and
 * each resume runs a full sync: like the web's foreground sync, at most one per window.
 */
const MIN_REFOCUS_INTERVAL_MS = 30_000;

/**
 * Focus moving into a frame of the page blurs the window but leaves the document
 * focused; only a window that lost focus to another app comes back.
 */
function onWindowRefocus(handler: () => void): Unsubscribe {
	let isAway = false;
	let lastResumeAt = Number.NEGATIVE_INFINITY;
	let blurCheck: ReturnType<typeof setTimeout> | undefined;
	const onBlur = () => {
		clearTimeout(blurCheck);
		blurCheck = setTimeout(() => {
			if (!document.hasFocus()) isAway = true;
		}, 0);
	};
	const onFocus = () => {
		clearTimeout(blurCheck);
		if (!isAway) return;
		isAway = false;
		const now = Date.now();
		if (now - lastResumeAt < MIN_REFOCUS_INTERVAL_MS) return;
		lastResumeAt = now;
		handler();
	};
	window.addEventListener("blur", onBlur);
	window.addEventListener("focus", onFocus);
	return () => {
		clearTimeout(blurCheck);
		window.removeEventListener("blur", onBlur);
		window.removeEventListener("focus", onFocus);
	};
}

/** For tests: forget the desktop subscription. */
export function resetAppEventsForTests(): void {
	shared = null;
}
