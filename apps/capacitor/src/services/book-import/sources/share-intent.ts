import { type PluginListenerHandle, registerPlugin } from "@capacitor/core";
import { convertCbrNative, copyNative } from "../../originals/stream";
import type { PickedFile } from "./file-picker";
import { readNativeFile } from "./read-file";

/** A file another app handed over, copied into the cache; one past the native cap has no copy. */
export type SharedFile =
	| { path: string; fileName: string; mimeType?: string; size: number; tooLarge?: undefined }
	| { tooLarge: true; fileName: string; mimeType?: string };

export type ShareReceivedEvent =
	| { kind?: "text"; text: string; subject?: string }
	/** `skipped`: streams not taken, past the count limit or unreadable. */
	| { kind: "files"; files: SharedFile[]; skipped: number };

/** The shared file as a picked one, so it takes the picker's import with its limits. */
export function pickedFromShared(file: SharedFile): PickedFile {
	if (file.tooLarge) throw new Error("FILE_TOO_LARGE");
	const { path } = file;
	return {
		name: file.fileName,
		mimeType: file.mimeType,
		size: file.size,
		readWhole: () => readNativeFile(path),
		copyInto: (backend, options) => copyNative(path, backend, options),
		convertCbr: (backend, options) => convertCbrNative(path, backend, options),
	};
}

interface ShareIntentPlugin {
	addListener(
		event: "shareReceived",
		cb: (data: ShareReceivedEvent) => void,
	): Promise<PluginListenerHandle>;
}

const ShareIntent = registerPlugin<ShareIntentPlugin>("ShareIntent");

/**
 * Subscribe to Android share/open-with intents. Two payload shapes:
 *   - text: ACTION_SEND with text/* — shared URLs or plain text.
 *   - files: ACTION_VIEW, ACTION_SEND with a stream or ACTION_SEND_MULTIPLE;
 *     the native plugin has already copied each stream into app cache.
 *
 * The plugin retains the most recent event, so a listener registered after a
 * cold-start share still receives it.
 *
 * Returns a handle; call `.remove()` to unsubscribe.
 */
export async function subscribeShareIntent(
	handler: (payload: ShareReceivedEvent) => void,
): Promise<PluginListenerHandle> {
	return ShareIntent.addListener("shareReceived", handler);
}
