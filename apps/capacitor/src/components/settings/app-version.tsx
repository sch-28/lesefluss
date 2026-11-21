import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { changelog } from "@lesefluss/core";
import { useQuery } from "@tanstack/react-query";
import { useRef } from "react";
import { toast } from "@/components/toast";
import { isLabsUnlocked, unlockLabs } from "@/services/reader-labs";

/** The newest release note's date: the web app ships continuously and has no version number. */
const WEB_UPDATED = changelog.reduce((newest, e) => (e.date > newest ? e.date : newest), "");

export function appVersionLabel(nativeVersion: string | null | undefined): string | null {
	if (Capacitor.isNativePlatform()) return nativeVersion ? `Version ${nativeVersion}` : null;
	return WEB_UPDATED ? `Web app, updated ${WEB_UPDATED}` : null;
}

export const LABS_UNLOCK_TAPS = 7;
/** A pause longer than this between taps starts the count again. */
const TAP_WINDOW_MS = 3000;

/**
 * The installed version, so a bug report or a What's new entry can be matched
 * to it. Quick taps unlock Labs on this device.
 */
export function AppVersionLine() {
	const { data } = useQuery({
		queryKey: ["app-version"],
		queryFn: () => App.getInfo().then((info) => info.version),
		enabled: Capacitor.isNativePlatform(),
		staleTime: Number.POSITIVE_INFINITY,
	});
	const label = appVersionLabel(data);
	const taps = useRef({ count: 0, last: 0 });

	const onTap = () => {
		const now = Date.now();
		const t = taps.current;
		t.count = now - t.last > TAP_WINDOW_MS ? 1 : t.count + 1;
		t.last = now;
		if (t.count < LABS_UNLOCK_TAPS) return;
		t.count = 0;
		if (isLabsUnlocked()) {
			toast.info("Labs is already unlocked");
			return;
		}
		unlockLabs();
		toast.success("Labs unlocked: see Settings, Reader");
	};

	if (!label) return <div className="min-h-10" aria-hidden="true" />;
	return (
		<button
			type="button"
			className="m-0 block min-h-10 w-full px-4 py-3 text-left text-muted-foreground text-xs"
			data-testid="app-version"
			onClick={onTap}
		>
			{label}
		</button>
	);
}
