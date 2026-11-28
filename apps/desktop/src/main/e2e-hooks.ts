// With LESEFLUSS_E2E=1, side effects record instead of happening; Playwright reads
// them through electronApp.evaluate(() => globalThis.__LESEFLUSS_E2E__).

import { isE2E } from "./dev-env";
import type { Cipher } from "./secret-store";

export { isE2E };

type E2EState = {
	externalOpens: string[];
	webPreferences: Record<string, unknown>[];
	coldStartUrls: string[][];
	deepLinkDrains: string[][];
	deepLinkDeliveries: string[][];
};

function state(): E2EState {
	const g = globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: E2EState };
	g.__LESEFLUSS_E2E__ ??= {
		externalOpens: [],
		webPreferences: [],
		coldStartUrls: [],
		deepLinkDrains: [],
		deepLinkDeliveries: [],
	};
	return g.__LESEFLUSS_E2E__;
}

export function e2eRecordExternalOpen(url: string): void {
	state().externalOpens.push(url);
}

export function e2eRecordWebPreferences(prefs: Record<string, unknown>): void {
	state().webPreferences.push(prefs);
}

export function e2eRecordColdStart(urls: string[]): void {
	state().coldStartUrls.push(urls);
}

export function e2eRecordDeepLinkDrain(urls: string[]): void {
	state().deepLinkDrains.push(urls);
}

export function e2eRecordDeepLinkDelivery(urls: readonly string[]): void {
	state().deepLinkDeliveries.push([...urls]);
}

/**
 * LESEFLUSS_E2E_KEYRING: "fake" stands in for the OS keyring with a reversible
 * cipher, so tests never touch the user's real keyring; "none" is a desktop without
 * one. Unset (and in every packaged build) the real safeStorage is used.
 */
export function e2eKeyring(): Cipher | null {
	if (!isE2E()) return null;
	const mode = process.env.LESEFLUSS_E2E_KEYRING;
	if (mode === "none") {
		return {
			isSecure: () => false,
			encrypt: () => {
				throw new Error("no keyring");
			},
			decrypt: () => {
				throw new Error("no keyring");
			},
		};
	}
	if (mode !== "fake") return null;
	const flip = (data: Buffer) => Buffer.from(data.map((byte) => byte ^ 0x5a));
	return {
		isSecure: () => true,
		encrypt: (text) => flip(Buffer.from(text, "utf8")),
		decrypt: (data) => flip(data).toString("utf8"),
	};
}
