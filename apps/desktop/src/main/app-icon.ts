import { readFileSync } from "node:fs";
import path from "node:path";
import { app, type NativeImage, nativeImage } from "electron";

let cached: NativeImage | null = null;

/** The app's own 512 px icon, copied into dist/ with the embedded build. */
export function appIconPath(): string {
	return path.join(app.getAppPath(), "dist", "icons", "icon-512.png");
}

// Linux reads the window icon from the window itself: an AppImage run directly
// installs no .desktop entry to match, and the taskbar would show a placeholder.
export function appIcon(): NativeImage {
	if (cached) return cached;
	try {
		cached = nativeImage.createFromBuffer(readFileSync(appIconPath()));
	} catch (err) {
		console.warn("app icon unavailable:", err);
		cached = nativeImage.createEmpty();
	}
	return cached;
}
