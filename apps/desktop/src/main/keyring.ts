import path from "node:path";
import { app, ipcMain, safeStorage } from "electron";
import { CHANNELS } from "../shared/ipc-contract";
import { e2eKeyring } from "./e2e-hooks";
import { senderWindow } from "./ipc";
import { isSecretKey, isSecretValue } from "./secret-keys";
import { type Cipher, createSecretStore, KEYRING_REQUIRED, type SecretStore } from "./secret-store";

/**
 * Electron picks the Linux backend from XDG_CURRENT_DESKTOP and falls back to
 * basic_text (a hardcoded key) on desktops it does not know (Hyprland, sway, i3),
 * so sign-in would fail there even with gnome-keyring or KWallet's Secret Service
 * running. Must run before app ready.
 */
export function preferSecretService(): void {
	if (process.platform === "linux")
		app.commandLine.appendSwitch("password-store", "gnome-libsecret");
}

export const safeStorageCipher: Cipher = {
	isSecure() {
		if (!safeStorage.isEncryptionAvailable()) return false;
		return !(
			process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text"
		);
	},
	encrypt: (text) => safeStorage.encryptString(text),
	decrypt: (data) => safeStorage.decryptString(data),
};

let store: SecretStore | null = null;

export function secretStore(): SecretStore {
	store ??= createSecretStore(
		path.join(app.getPath("userData"), "secrets.json"),
		e2eKeyring() ?? safeStorageCipher,
	);
	return store;
}

let isWarned = false;

function warnOnceWithoutKeyring(): void {
	if (isWarned) return;
	isWarned = true;
	const backend = process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : "os";
	console.warn(`secrets: no usable keyring (backend ${backend}); credentials are not stored`);
}

function keyOf(payload: unknown): string {
	const key = (payload as { key?: unknown } | null)?.key;
	if (!isSecretKey(key)) throw new Error("secrets: not a secret key");
	return key;
}

export function registerSecretHandlers(): void {
	ipcMain.handle(CHANNELS.secretsGet, (event, payload: unknown) => {
		senderWindow(event);
		return secretStore().get(keyOf(payload));
	});
	ipcMain.handle(CHANNELS.secretsSet, async (event, payload: unknown) => {
		senderWindow(event);
		const key = keyOf(payload);
		const value = (payload as { value?: unknown }).value;
		if (!isSecretValue(value)) throw new Error("secrets: value must be a short string");
		try {
			await secretStore().set(key, value);
		} catch (err) {
			if (err instanceof Error && err.message === KEYRING_REQUIRED && !e2eKeyring()) {
				warnOnceWithoutKeyring();
			}
			throw err;
		}
	});
	ipcMain.handle(CHANNELS.secretsRemove, (event, payload: unknown) => {
		senderWindow(event);
		return secretStore().remove(keyOf(payload));
	});
	ipcMain.handle(CHANNELS.secretsClear, (event) => {
		senderWindow(event);
		return secretStore().clear();
	});
}
