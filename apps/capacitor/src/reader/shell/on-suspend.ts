import { App as CapacitorApp } from "@capacitor/app";

/** Close, bfcache, a tab switch or an app suspend can end the page without an unmount. */
export function onSuspend(flush: () => void): () => void {
	const onVisibility = () => {
		if (document.visibilityState === "hidden") flush();
	};
	window.addEventListener("pagehide", flush);
	document.addEventListener("visibilitychange", onVisibility);
	const pause = CapacitorApp.addListener("pause", flush);
	return () => {
		window.removeEventListener("pagehide", flush);
		document.removeEventListener("visibilitychange", onVisibility);
		void pause.then((handle) => handle.remove()).catch(() => {});
	};
}
