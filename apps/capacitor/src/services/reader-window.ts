import { Capacitor, registerPlugin } from "@capacitor/core";
import { type ReaderOrientation, SETTING_CONSTRAINTS } from "@lesefluss/core";
import { log } from "../utils/log";

interface ReaderWindowPlugin {
	setBrightness(options: { value: number }): Promise<void>;
	setOrientation(options: { orientation: ReaderOrientation }): Promise<void>;
	setImmersive(options: { on: boolean }): Promise<void>;
	setPageColor(options: { color: string }): Promise<void>;
}

export const IS_READER_WINDOW_SUPPORTED = Capacitor.getPlatform() === "android";

const ReaderWindowNative = IS_READER_WINDOW_SUPPORTED
	? registerPlugin<ReaderWindowPlugin>("ReaderWindow")
	: null;

export const SYSTEM_BRIGHTNESS = -1;

/** The window brightness, 0.01..1, for a stored percent; the system's when that is on or the screen is e-ink. */
export function windowBrightnessFor(
	settings: { readerSystemBrightness: boolean; readerBrightness: number } | undefined,
	isEinkMode: boolean,
): number {
	if (!settings || settings.readerSystemBrightness || isEinkMode) return SYSTEM_BRIGHTNESS;
	const { min, max } = SETTING_CONSTRAINTS.READER_BRIGHTNESS;
	const percent = Math.min(max, Math.max(min, Math.round(settings.readerBrightness)));
	return Number.isFinite(percent) ? percent / 100 : SYSTEM_BRIGHTNESS;
}

function warn(what: string) {
	return (err: unknown) => log.warn("reader-window", `${what} failed:`, err);
}

export function setWindowBrightness(value: number): void {
	ReaderWindowNative?.setBrightness({ value }).catch(warn("brightness"));
}

export function setWindowOrientation(orientation: ReaderOrientation): void {
	ReaderWindowNative?.setOrientation({ orientation }).catch(warn("orientation"));
}

export function setWindowImmersive(on: boolean): void {
	ReaderWindowNative?.setImmersive({ on }).catch(warn("immersive"));
}

/** The colour Android paints beside the page in fullscreen, where a side cutout keeps its band. */
export function setWindowPageColor(color: string): void {
	ReaderWindowNative?.setPageColor({ color }).catch(warn("page colour"));
}

/** `#rrggbb` for any CSS colour the WebView paints (oklch included), or null where none paints. */
export function toHexColor(cssColor: string): string | null {
	const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
	if (!context || !cssColor) return null;
	context.fillStyle = cssColor;
	context.fillRect(0, 0, 1, 1);
	const [r, g, b, alpha] = context.getImageData(0, 0, 1, 1).data;
	if (alpha === 0) return null;
	return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
