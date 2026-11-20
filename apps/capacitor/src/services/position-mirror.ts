import { Capacitor, registerPlugin } from "@capacitor/core";
import { errorMessage, reportEvent } from "./telemetry";

type MirrorEntry = { word: number; at: number; rev: number; stamp?: number };

interface PositionMirrorPlugin {
	put(options: { bookId: string } & MirrorEntry): Promise<void>;
	clear(options: { bookId: string; atMost?: number }): Promise<void>;
	getAll(): Promise<{ entries: Record<string, unknown> }>;
}

let plugin: PositionMirrorPlugin | null | undefined;
// Resolved on first use: importing the DB must not need a platform bridge.
function nativeMirror(): PositionMirrorPlugin | null {
	if (plugin === undefined) {
		plugin =
			Capacitor.getPlatform() === "android"
				? registerPlugin<PositionMirrorPlugin>("PositionMirror")
				: null;
	}
	return plugin;
}

const RESTORE_TIMEOUT_MS = 1500;

function reportFailure(err: unknown) {
	reportEvent("position_mirror_failed", { message: errorMessage(err) });
}

export function mirrorPosition(bookId: string, entry: MirrorEntry): void {
	nativeMirror()
		?.put({ bookId, ...entry })
		.catch(reportFailure);
}

/** Without `atMost` the book's entry goes whatever it holds. */
export function clearMirroredPosition(bookId: string, atMost?: number): void {
	nativeMirror()?.clear({ bookId, atMost }).catch(reportFailure);
}

/** The native copies, unchecked; empty off Android, on a failure or when the bridge stalls. */
export async function readMirroredPositions(): Promise<Record<string, unknown>> {
	const mirror = nativeMirror();
	if (!mirror) return {};
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<null>((resolve) => {
		timer = setTimeout(() => resolve(null), RESTORE_TIMEOUT_MS);
	});
	try {
		const result = await Promise.race([mirror.getAll(), timeout]);
		if (result === null) reportFailure(new Error("getAll timed out"));
		return result?.entries ?? {};
	} catch (err) {
		reportFailure(err);
		return {};
	} finally {
		clearTimeout(timer);
	}
}
