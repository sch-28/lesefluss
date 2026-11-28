// With LESEFLUSS_E2E=1, side effects record instead of happening; Playwright reads
// them through electronApp.evaluate(() => globalThis.__LESEFLUSS_E2E__).

import { isE2E } from "./dev-env";
import type { OriginalRequestRecord } from "./originals-store";
import type { Cipher } from "./secret-store";
import type { InstallKind, UpdateEngine } from "./updater";

export { isE2E };

type E2EState = {
	externalOpens: string[];
	webPreferences: Record<string, unknown>[];
	coldStartUrls: string[][];
	deepLinkDrains: string[][];
	deepLinkDeliveries: string[][];
	originalRequests: OriginalRequestRecord[];
	updateInstalls: string[];
	signatureFetches: string[];
	/** The tray's menu as last built, with clicks the test can run. */
	trayMenu: { label: string; click?: () => void }[];
	trayClick: (() => void) | null;
	/** Presses the registered show-or-hide shortcut. */
	pressHotkey: (() => void) | null;
	flushes: string[];
};

function state(): E2EState {
	const g = globalThis as typeof globalThis & { __LESEFLUSS_E2E__?: E2EState };
	g.__LESEFLUSS_E2E__ ??= {
		externalOpens: [],
		webPreferences: [],
		coldStartUrls: [],
		deepLinkDrains: [],
		deepLinkDeliveries: [],
		originalRequests: [],
		updateInstalls: [],
		signatureFetches: [],
		trayMenu: [],
		trayClick: null,
		pressHotkey: null,
		flushes: [],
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

export function e2eRecordOriginalRequest(record: OriginalRequestRecord): void {
	state().originalRequests.push(record);
}

/** LESEFLUSS_E2E_IMPORT_CHUNK_DELAY_MS slows the import copy, so a test can cancel it midway. */
export function e2eImportChunkDelayMs(): number | undefined {
	if (!isE2E()) return undefined;
	const ms = Number(process.env.LESEFLUSS_E2E_IMPORT_CHUNK_DELAY_MS);
	return Number.isFinite(ms) && ms > 0 ? ms : undefined;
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

/**
 * LESEFLUSS_E2E_UPDATE (JSON) stands in for the release feed: the feed offers `version`,
 * the download is `file`, and the release's .sig is `signature` (null: none). The real
 * signature check runs on them against `publicKey`; an install is recorded, never run.
 */
export function e2eUpdater(): {
	kind: InstallKind;
	engine: UpdateEngine;
	publicKey: string;
	fetchSignature(url: string): Promise<string | null>;
} | null {
	if (!isE2E() || !process.env.LESEFLUSS_E2E_UPDATE) return null;
	const fake = JSON.parse(process.env.LESEFLUSS_E2E_UPDATE) as {
		kind: InstallKind;
		version: string;
		file: string;
		publicKey: string;
		signature: string | null;
	};
	return {
		kind: fake.kind,
		publicKey: fake.publicKey,
		engine: {
			check: async () => fake.version,
			download: async () => [fake.file],
			installerPath: () => fake.file,
			install: () => {
				state().updateInstalls.push(fake.version);
			},
		},
		fetchSignature: async (url) => {
			state().signatureFetches.push(url);
			return fake.signature;
		},
	};
}

/**
 * The tray in a test: recorded, never on the machine's panel. LESEFLUSS_E2E_TRAY=none
 * is a desktop without one (GNOME without AppIndicator).
 */
export function e2eTray(): {
	available: boolean;
	setMenu(items: { label: string; click?: () => void }[]): void;
	onClick(click: () => void): void;
} | null {
	if (!isE2E()) return null;
	return {
		available: process.env.LESEFLUSS_E2E_TRAY !== "none",
		setMenu: (items) => {
			state().trayMenu = items;
		},
		onClick: (click) => {
			state().trayClick = click;
		},
	};
}

/**
 * The global shortcut in a test, never a grab on the machine's keyboard.
 * LESEFLUSS_E2E_HOTKEY=taken is a shortcut another app holds.
 */
export function e2eHotkey(): {
	register(accelerator: string, trigger: () => void): boolean;
	unregister(accelerator: string): void;
} | null {
	if (!isE2E()) return null;
	return {
		register: (_accelerator, trigger) => {
			if (process.env.LESEFLUSS_E2E_HOTKEY === "taken") return false;
			state().pressHotkey = trigger;
			return true;
		},
		unregister: () => {
			state().pressHotkey = null;
		},
	};
}

/** Why the page was asked to flush its saves ("quit", "hide"), and what it answered. */
export function e2eRecordFlush(entry: string): void {
	state().flushes.push(entry);
}
