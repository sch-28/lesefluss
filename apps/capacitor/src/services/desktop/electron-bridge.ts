import type { DesktopBridge } from "./bridge";

/** The object apps/desktop/src/preload/index.ts exposes; typed here against bridge.ts. */
type ElectronShellBridge = DesktopBridge & { isDesktop: true };

let bridge: DesktopBridge | null = null;

/** One object for the page's life, so hooks that depend on it do not rerun on every render. */
export function electronBridge(): DesktopBridge {
	if (bridge) return bridge;
	const shell = (window as unknown as { __LESEFLUSS_DESKTOP__: ElectronShellBridge })
		.__LESEFLUSS_DESKTOP__;
	bridge = {
		platform: shell.platform,
		version: shell.version,
		openExternal: shell.openExternal,
		window: shell.window,
		db: shell.db,
		secrets: shell.secrets,
		deepLink: shell.deepLink,
		originals: shell.originals,
		connectors: shell.connectors,
		serial: shell.serial,
		pairing: shell.pairing,
		updater: shell.updater,
		settings: shell.settings,
		tray: shell.tray,
		lifecycle: shell.lifecycle,
	};
	return bridge;
}
