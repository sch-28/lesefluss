import type { KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { app, ipcMain } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { e2eUpdater } from "./e2e-hooks";
import { senderWindow } from "./ipc";
import { UPDATE_PUBLIC_KEY_B64 } from "./update-key";
import { parseUpdatePublicKey } from "./update-signature";
import {
	createUpdater,
	type InstallKind,
	installKind,
	type UpdateEngine,
	type Updater,
	type UpdaterDeps,
} from "./updater";

function readPackageType(): string | null {
	try {
		return readFileSync(path.join(process.resourcesPath, "package-type"), "utf8").trim();
	} catch {
		return null;
	}
}

// A real .sig is 89 bytes; the cap keeps a hostile release from filling memory.
const MAX_SIGNATURE_BYTES = 1024;

async function fetchSignature(url: string): Promise<string | null> {
	// Bounded, so a hung connection fails the update instead of leaving it pending.
	const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
	if (!res.ok || !res.body) return null;
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of res.body) {
		size += chunk.length;
		if (size > MAX_SIGNATURE_BYTES) throw new Error("the signature file is too large");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

async function electronUpdaterEngine(kind: NonNullable<InstallKind>): Promise<UpdateEngine> {
	const { AppImageUpdater, DebUpdater, NsisUpdater } = await import("electron-updater");
	// Chosen by installKind, not by electron-updater's own guess from resources/package-type,
	// so the updater that installs is always the one whose download was verified.
	const updater =
		kind === "appimage"
			? new AppImageUpdater()
			: kind === "deb"
				? new DebUpdater()
				: new NsisUpdater();
	updater.autoDownload = false;
	// Only Updater.install may install, and only what was verified; never on quit.
	updater.autoInstallOnAppQuit = false;
	// Without a listener, an "error" event throws out of electron-updater's internals.
	updater.on("error", (err) => console.warn("[updater]", err));
	return {
		async check() {
			const result = await updater.checkForUpdates();
			return result?.isUpdateAvailable ? result.updateInfo.version : null;
		},
		download: () => updater.downloadUpdate(),
		installerPath: () => (updater as unknown as { installerPath: string | null }).installerPath,
		install() {
			// The new version starts before this one has quit; holding the lock, this
			// instance would take its launch as a second instance and it would exit.
			app.releaseSingleInstanceLock();
			let failed = false;
			const onError = () => {
				failed = true;
			};
			updater.once("error", onError);
			updater.quitAndInstall(true, true);
			updater.off("error", onError);
			if (failed) {
				app.requestSingleInstanceLock();
				throw new Error("update: the install did not start");
			}
		},
	};
}

// A malformed baked key fails CI (verify-appimage.mjs); in an app that shipped one anyway
// it refuses AppImage updates without taking the Windows updater down with it.
function bakedPublicKey(): KeyObject | null {
	try {
		return parseUpdatePublicKey(UPDATE_PUBLIC_KEY_B64);
	} catch (err) {
		console.error("[updater] the update public key is malformed:", err);
		return null;
	}
}

async function productionDeps(): Promise<UpdaterDeps> {
	const kind = installKind({
		isPackaged: app.isPackaged,
		platform: process.platform,
		appImage: process.env.APPIMAGE,
		packageType: process.platform === "linux" ? readPackageType() : null,
	});
	const idle: UpdateEngine = {
		check: async () => null,
		download: async () => [],
		installerPath: () => null,
		install: () => {},
	};
	return {
		kind,
		engine: kind ? await electronUpdaterEngine(kind) : idle,
		publicKey: bakedPublicKey(),
		fetchSignature,
	};
}

let updater: Promise<Updater> | null = null;

function getUpdater(): Promise<Updater> {
	updater ??= (async () => {
		const fake = e2eUpdater();
		if (fake) return createUpdater({ ...fake, publicKey: parseUpdatePublicKey(fake.publicKey) });
		return createUpdater(await productionDeps());
	})();
	return updater;
}

export function registerUpdaterHandlers(): void {
	ipcMain.handle(CHANNELS.updaterCheck, async (event) => {
		senderWindow(event);
		return (await getUpdater()).check();
	});
	ipcMain.handle(CHANNELS.updaterDownload, async (event) => {
		senderWindow(event);
		return (await getUpdater()).download();
	});
	ipcMain.handle(CHANNELS.updaterInstall, async (event) => {
		senderWindow(event);
		(await getUpdater()).install();
	});
}
