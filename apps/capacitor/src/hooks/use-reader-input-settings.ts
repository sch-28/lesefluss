import {
	DEFAULT_SETTINGS,
	SETTING_CONSTRAINTS,
	TAP_ZONE_PRESETS,
	type TapZonePreset,
} from "@lesefluss/core";
import { queryHooks } from "../services/db/hooks";

/** An unknown value (a newer client's) reads as the default. */
export const tapZonesFor = (value: string | null | undefined): TapZonePreset =>
	TAP_ZONE_PRESETS.find((p) => p === value) ?? DEFAULT_SETTINGS.TAP_ZONES;

export function autoScrollSpeedFor(value: number | null | undefined): number {
	const { min, max } = SETTING_CONSTRAINTS.AUTO_SCROLL_SPEED;
	const speed = value ?? DEFAULT_SETTINGS.AUTO_SCROLL_SPEED;
	return Number.isFinite(speed)
		? Math.min(max, Math.max(min, speed))
		: DEFAULT_SETTINGS.AUTO_SCROLL_SPEED;
}

/** Tap zones and auto-scroll speed: how the reader takes input on this device, never synced. */
export function useReaderInputSettings() {
	const { data: settings } = queryHooks.useSettings();
	const { mutate } = queryHooks.useSaveSettings();
	return {
		tapZones: tapZonesFor(settings?.tapZones),
		autoScrollSpeed: autoScrollSpeedFor(settings?.autoScrollSpeed),
		isEinkMode: settings?.einkMode ?? false,
		setTapZones: (tapZones: TapZonePreset) => mutate({ tapZones }),
		setAutoScrollSpeed: (autoScrollSpeed: number) => mutate({ autoScrollSpeed }),
	};
}
