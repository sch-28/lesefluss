import { DEFAULT_SETTINGS, READER_ORIENTATIONS, type ReaderOrientation } from "@lesefluss/core";
import { useEffect } from "react";
import { queryHooks } from "../../services/db/hooks";
import {
	IS_READER_WINDOW_SUPPORTED,
	SYSTEM_BRIGHTNESS,
	setWindowBrightness,
	setWindowImmersive,
	setWindowOrientation,
	windowBrightnessFor,
} from "../../services/reader-window";
import { useWakeLock } from "./use-wake-lock";

export function readerOrientationFor(raw: string | undefined): ReaderOrientation {
	return READER_ORIENTATIONS.find((o) => o === raw) ?? "auto";
}

/**
 * What an open book asks of the screen, in every reader view: kept awake, an
 * orientation, a brightness and hidden system bars. Each is given back when
 * the reader closes.
 */
export function useReaderWindow() {
	const { data: settings } = queryHooks.useSettings();
	useWakeLock(
		settings?.readerKeepScreenOn ?? DEFAULT_SETTINGS.READER_KEEP_SCREEN_ON,
		"reader-keep-screen-on",
	);

	const orientation = readerOrientationFor(settings?.readerOrientation);
	const brightness = windowBrightnessFor(settings, settings?.einkMode ?? false);
	const isImmersive = settings?.readerFullscreen ?? DEFAULT_SETTINGS.READER_FULLSCREEN;

	useEffect(() => {
		if (IS_READER_WINDOW_SUPPORTED) setWindowOrientation(orientation);
	}, [orientation]);
	useEffect(() => {
		if (IS_READER_WINDOW_SUPPORTED) setWindowBrightness(brightness);
	}, [brightness]);
	useEffect(() => {
		if (IS_READER_WINDOW_SUPPORTED) setWindowImmersive(isImmersive);
	}, [isImmersive]);

	useEffect(() => {
		if (!IS_READER_WINDOW_SUPPORTED) return;
		return () => {
			setWindowOrientation("auto");
			setWindowBrightness(SYSTEM_BRIGHTNESS);
			setWindowImmersive(false);
		};
	}, []);
}
