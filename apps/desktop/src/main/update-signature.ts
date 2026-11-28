import type { KeyObject } from "node:crypto";
import { publicKeyFromBase64 } from "../../scripts/update-signing.mjs";

// electron-updater only checks the SHA-512 in latest-linux.yml, which proves the file
// matches the feed, not that the feed is ours; the .sig CI writes beside each AppImage
// (scripts/sign-appimage.mjs) does.

/** The raw 32-byte public key (base64), or null when none is configured. */
export function parseUpdatePublicKey(base64: string): KeyObject | null {
	return base64 ? publicKeyFromBase64(base64) : null;
}

export function signatureUrl(repo: string, version: string, fileName: string): string {
	return `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(fileName)}.sig`;
}
