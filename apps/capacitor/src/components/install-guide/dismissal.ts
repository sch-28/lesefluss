import { installGuideKind } from "@/utils/platform";

// Kept in the tab's localStorage, not the synced settings: the Home Screen app has its own storage and never shows the guide.
const DISMISSED_KEY = "lesefluss:install-guide-dismissed";

export function isInstallGuideDismissed(): boolean {
	try {
		return localStorage.getItem(DISMISSED_KEY) === "1";
	} catch {
		return false;
	}
}

export function dismissInstallGuide(): void {
	try {
		localStorage.setItem(DISMISSED_KEY, "1");
	} catch {
		// Best-effort: without storage the guide comes back on the next visit.
	}
}

/** For an explicit request to see the guide again, e.g. the website's iPhone button. */
export function resetInstallGuide(): void {
	try {
		localStorage.removeItem(DISMISSED_KEY);
	} catch {}
}

export function shouldOfferInstallGuide(): boolean {
	return installGuideKind() !== null && !isInstallGuideDismissed();
}
