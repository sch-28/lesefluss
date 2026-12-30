import { Capacitor, type PluginListenerHandle, registerPlugin } from "@capacitor/core";

interface NoisyAudioPlugin {
	addListener(event: "becomingNoisy", cb: () => void): Promise<PluginListenerHandle>;
}

const NoisyAudioNative = registerPlugin<NoisyAudioPlugin>("NoisyAudio");

/** Headphones or a Bluetooth output went away, so sound moves to the speaker. Android only. Returns the unsubscribe. */
export function subscribeNoisyAudio(handler: () => void): () => void {
	if (Capacitor.getPlatform() !== "android") return () => {};
	let isSubscribed = true;
	const added = NoisyAudioNative.addListener("becomingNoisy", () => {
		if (isSubscribed) handler();
	}).catch(() => null);
	return () => {
		isSubscribed = false;
		added.then((handle) => handle?.remove());
	};
}
