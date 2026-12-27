import { Capacitor, registerPlugin } from "@capacitor/core";

/** `sdkInt` is absent on native shells built before it was added. */
type DeviceInfo = { manufacturer: string; brand: string; model: string; sdkInt?: number };

type DeviceInfoPlugin = {
	getInfo(): Promise<DeviceInfo>;
	isMetered(): Promise<{ metered: boolean }>;
};

const DeviceInfoNative = registerPlugin<DeviceInfoPlugin>("DeviceInfo");

let cached: Promise<DeviceInfo | null> | null = null;

/** Null off Android and on native shells built before the plugin existed. */
export function getDeviceInfo(): Promise<DeviceInfo | null> {
	if (!cached) {
		cached =
			Capacitor.getPlatform() === "android"
				? DeviceInfoNative.getInfo().catch(() => null)
				: Promise.resolve(null);
	}
	return cached;
}

/**
 * Whether Android counts the current connection as metered: a phone hotspot is Wi-Fi to
 * @capacitor/network but metered here. False off Android and on shells built before it.
 */
export async function isNetworkMetered(): Promise<boolean> {
	if (Capacitor.getPlatform() !== "android") return false;
	try {
		return (await DeviceInfoNative.isMetered()).metered;
	} catch {
		return false;
	}
}

/** Android 13 (API 33) on shows its own clipboard chip on every copy; a toast of ours would sit over it. */
export async function systemAnnouncesCopy(): Promise<boolean> {
	return ((await getDeviceInfo())?.sdkInt ?? 0) >= 33;
}

/**
 * Makers whose Android devices are e-readers. Matched as substrings of the
 * lower-cased manufacturer and brand. The list only saves a tap: every device
 * can switch e-ink mode on by hand, so a missing maker costs nothing and a
 * maker that also sells LCD devices must stay off it.
 */
const EINK_MAKERS = [
	"onyx",
	"boox",
	"bigme",
	"boyue",
	"likebook",
	"meebook",
	"pocketbook",
	"dasung",
	"ratta",
	"supernote",
	"moaan",
	"inkpalm",
	"hanvon",
	"fidibook",
	"tolino",
	"kobo",
	"barnesandnoble",
];

export function isEinkManufacturer(info: Pick<DeviceInfo, "manufacturer" | "brand">): boolean {
	const names = [info.manufacturer, info.brand].map((name) => name.toLowerCase());
	return EINK_MAKERS.some((maker) => names.some((name) => name.includes(maker)));
}
