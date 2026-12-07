import { APP_LINK_ORIGIN } from "../deep-links/parse";
import { SYNC_URL } from "../sync/auth-client";

/**
 * The server a pair link opens: the one this build syncs with, so a dev or
 * staging build's QR code reaches its own server. Production syncs with
 * lesefluss.app, the origin the release app's App Links claim.
 */
export function pairLinkOrigin(syncUrl: string = SYNC_URL): string {
	if (syncUrl) {
		try {
			return new URL(syncUrl).origin;
		} catch {
			return APP_LINK_ORIGIN;
		}
	}
	// A web build talks to the server it was served from.
	if (typeof window !== "undefined" && window.location.protocol === "https:") {
		return window.location.origin;
	}
	return APP_LINK_ORIGIN;
}

/** Links typed or pasted in: this build's own server, and lesefluss.app from a release device. */
export function acceptedPairOrigins(syncUrl: string = SYNC_URL): string[] {
	return [...new Set([pairLinkOrigin(syncUrl), APP_LINK_ORIGIN])];
}
