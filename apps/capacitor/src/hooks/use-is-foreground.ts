import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { useEffect, useRef, useState } from "react";

/**
 * Foreground as either platform reports it: the web build has no app state, native WebViews may keep "visible".
 * `onBackground` runs on each trip away, also when the return lands in the same render.
 */
export function useIsForeground(onBackground?: () => void): boolean {
	const [isForeground, setIsForeground] = useState(() => document.visibilityState === "visible");
	const onBackgroundRef = useRef(onBackground);
	onBackgroundRef.current = onBackground;
	useEffect(() => {
		const report = (isActive: boolean) => {
			if (!isActive) onBackgroundRef.current?.();
			setIsForeground(isActive);
		};
		const onVisibility = () => report(document.visibilityState === "visible");
		document.addEventListener("visibilitychange", onVisibility);
		const handle = Capacitor.isNativePlatform()
			? CapacitorApp.addListener("appStateChange", ({ isActive }) => report(isActive))
			: null;
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			handle?.then((h) => h.remove());
		};
	}, []);
	return isForeground;
}
