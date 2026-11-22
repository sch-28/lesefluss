import { useSyncExternalStore } from "react";
import { isDevBuild } from "./app-variant";

/**
 * Device-local on purpose: localStorage, not the synced settings row, so the
 * labs reader never follows an account onto another device.
 */
const NEW_READER_KEY = "lesefluss:labs-new-reader";
const LABS_UNLOCKED_KEY = "lesefluss:labs-unlocked";

const listeners = new Set<() => void>();

function readStored(key: string): string | null {
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

const readFlag = (key: string): boolean => readStored(key) === "1";

function writeFlag(key: string, value: "1" | "0" | null): void {
	try {
		if (value === null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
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

/** The dev build starts with the new reader on; a stored choice either way wins. */
export function isNewReaderOn(): boolean {
	if (!isLabsUnlocked()) return false;
	const stored = readStored(NEW_READER_KEY);
	return stored === null ? isDevBuild() : stored === "1";
}

export function setNewReaderOn(on: boolean): void {
	writeFlag(NEW_READER_KEY, on ? "1" : isDevBuild() ? "0" : null);
}

export function useNewReaderOn(): boolean {
	return useSyncExternalStore(subscribe, isNewReaderOn);
}

export function isLabsUnlocked(): boolean {
	return import.meta.env.DEV || isDevBuild() || readFlag(LABS_UNLOCKED_KEY);
}

export function unlockLabs(): void {
	writeFlag(LABS_UNLOCKED_KEY, "1");
}

export function useLabsUnlocked(): boolean {
	return useSyncExternalStore(subscribe, isLabsUnlocked);
}
