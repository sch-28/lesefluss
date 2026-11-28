import { app } from "electron";
import { DEV_URL } from "./dev-env";
import { openExternal } from "./external-open";
import { isAppNavigation, isWebUrl } from "./navigation";
import { APP_ORIGIN } from "./protocol";

// What the app asks the browser for; everything else (camera, location, ...) is refused.
const ALLOWED_PERMISSIONS = new Set(["clipboard-read", "clipboard-sanitized-write", "fullscreen"]);

function openOutside(url: string): void {
	if (!isWebUrl(url)) return;
	void openExternal(url).catch((err) => console.warn("[guard] open external failed:", err));
}

// On every webContents, present and future, so a later window or frame never gets
// the preload bridge without these rules.
export function installWebContentsGuard(): void {
	app.on("web-contents-created", (_event, contents) => {
		contents.setWindowOpenHandler(({ url }) => {
			openOutside(url);
			return { action: "deny" };
		});
		const blockNavigation = (event: { preventDefault: () => void }, url: string) => {
			if (isAppNavigation(url, APP_ORIGIN, DEV_URL)) return;
			event.preventDefault();
			openOutside(url);
		};
		contents.on("will-navigate", blockNavigation);
		contents.on("will-redirect", blockNavigation);
		contents.on("will-attach-webview", (event) => event.preventDefault());
		contents.session.setPermissionRequestHandler((_wc, permission, callback) =>
			callback(ALLOWED_PERMISSIONS.has(permission)),
		);
		contents.session.setPermissionCheckHandler((_wc, permission) =>
			ALLOWED_PERMISSIONS.has(permission),
		);
	});
}
