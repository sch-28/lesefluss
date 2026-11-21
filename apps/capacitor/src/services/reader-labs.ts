import { useSyncExternalStore } from "react";

/**
 * Device-local on purpose: localStorage, not the synced settings row, so the
 * labs reader never follows an account onto another device.
 */
const NEW_READER_KEY = "lesefluss:labs-new-reader";
const LABS_UNLOCKED_KEY = "lesefluss:labs-unlocked";

const listeners = new Set<() => void>();

function readFlag(key: string): boolean {
	try {
		return localStorage.getItem(key) === "1";
	} catch {
		return false;
	}
}

function writeFlag(key: string, on: boolean): void {
	try {
		if (on) localStorage.setItem(key, "1");
		else localStorage.removeItem(key);
	} catch {
		// best-effort: private mode / disabled storage leaves the flag off
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function isNewReaderOn(): boolean {
	return isLabsUnlocked() && readFlag(NEW_READER_KEY);
}

export function setNewReaderOn(on: boolean): void {
	writeFlag(NEW_READER_KEY, on);
}

export function useNewReaderOn(): boolean {
	return useSyncExternalStore(subscribe, isNewReaderOn);
}

export function isLabsUnlocked(): boolean {
	return import.meta.env.DEV || readFlag(LABS_UNLOCKED_KEY);
}

export function unlockLabs(): void {
	writeFlag(LABS_UNLOCKED_KEY, true);
}

export function useLabsUnlocked(): boolean {
	return useSyncExternalStore(subscribe, isLabsUnlocked);
}
