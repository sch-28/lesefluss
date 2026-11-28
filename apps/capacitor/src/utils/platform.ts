import { Capacitor } from "@capacitor/core";

/** True when running in a browser (not inside a native Capacitor WebView). The desktop app is one too. */
export const IS_WEB = Capacitor.getPlatform() === "web";

/** True in the desktop app: its preload exposes the bridge object (apps/desktop, LESE-126), never a flag. */
export const IS_DESKTOP = typeof window !== "undefined" && "__LESEFLUSS_DESKTOP__" in window;

/** True in the installed web app (Home Screen on iOS, an installed app on desktop or Android). */
export function isStandalone(): boolean {
	if ((navigator as Navigator & { standalone?: boolean }).standalone === true) return true;
	return (
		window.matchMedia?.("(display-mode: standalone), (display-mode: fullscreen)").matches ?? false
	);
}

type BrowserHints = { userAgent: string; platform: string; maxTouchPoints: number };

// Other iOS browsers and in-app views: in-app views cannot add to the Home Screen at all, and the
// guide's steps are written for Safari's toolbar.
const NOT_SAFARI =
	/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|YaBrowser|DuckDuckGo|GSA\/|FBAN|FBAV|Instagram|Line\/|Twitter|Snapchat|LinkedInApp|Pinterest|musical_ly/;

/** Safari on iPhone or iPad, another iOS browser or in-app view, or null off iOS. */
export function iosBrowser({
	userAgent,
	platform,
	maxTouchPoints,
}: BrowserHints): "safari" | "other" | null {
	// iPadOS Safari asks for the desktop site and reports itself as a Mac.
	const isIos =
		/iPhone|iPad|iPod/.test(userAgent) || (platform === "MacIntel" && maxTouchPoints > 1);
	if (!isIos) return null;
	const looksLikeSafari = /Version\/[\d.]+.*Safari\//.test(userAgent);
	return looksLikeSafari && !NOT_SAFARI.test(userAgent) ? "safari" : "other";
}

/** Which Add to Home Screen guide this visitor gets: none in the native app, the installed app or off iOS. */
export function installGuideKind(): "safari" | "other" | null {
	if (!IS_WEB || typeof navigator === "undefined" || isStandalone()) return null;
	return iosBrowser({
		userAgent: navigator.userAgent,
		platform: navigator.platform,
		maxTouchPoints: navigator.maxTouchPoints ?? 0,
	});
}
