import { Capacitor, registerPlugin } from "@capacitor/core";
import { reportEvent } from "./telemetry";

export type RendererRestart = { reason: "crashed" | "killed"; bookId: string | null };

type RendererRecoveryPlugin = { take(): Promise<{ reason?: string; bookId?: string }> };

const RendererRecoveryNative = registerPlugin<RendererRecoveryPlugin>("RendererRecovery");

export const RENDERER_RESTART_EVENT = "renderer_restart";

let taken: Promise<RendererRestart | null> | null = null;

/**
 * The renderer death that restarted this launch, once per launch: the native flag
 * is cleared on read. Null off Android and on shells built before the plugin.
 * Android 7 (API 24-25) has no renderer-gone callback, so a loss there is never seen.
 */
export function takeRendererRestart(): Promise<RendererRestart | null> {
	if (!taken) {
		taken =
			Capacitor.getPlatform() === "android"
				? RendererRecoveryNative.take()
						.then(parseRestart)
						.catch(() => null)
				: Promise.resolve(null);
		void taken.then((restart) => {
			if (restart) reportRendererRestart(restart.reason);
		});
	}
	return taken;
}

export function parseRestart(raw: { reason?: string; bookId?: string }): RendererRestart | null {
	if (raw.reason !== "crashed" && raw.reason !== "killed") return null;
	return { reason: raw.reason, bookId: raw.bookId || null };
}

/** Only the reason goes out: not the book, not what was on screen. */
export function reportRendererRestart(reason: RendererRestart["reason"]): void {
	reportEvent(RENDERER_RESTART_EVENT, { extra: { reason } });
}
