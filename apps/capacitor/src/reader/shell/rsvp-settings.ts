import { DEFAULT_SETTINGS, type RsvpSettings } from "@lesefluss/core";
import { useMemo } from "react";
import { queryHooks } from "@/services/db/hooks";

/** The RSVP engine's settings from the stored ones, defaults while they load. */
export function useRsvpSettings(): RsvpSettings {
	const { data: settings } = queryHooks.useSettings();
	return useMemo<RsvpSettings>(
		() => ({
			wpm: settings?.wpm ?? DEFAULT_SETTINGS.WPM,
			delayComma: settings?.delayComma ?? DEFAULT_SETTINGS.DELAY_COMMA,
			delayPeriod: settings?.delayPeriod ?? DEFAULT_SETTINGS.DELAY_PERIOD,
			accelStart: settings?.accelStart ?? DEFAULT_SETTINGS.ACCEL_START,
			accelRate: settings?.accelRate ?? DEFAULT_SETTINGS.ACCEL_RATE,
			xOffset: settings?.xOffset ?? DEFAULT_SETTINGS.X_OFFSET,
			focalLetterColor: settings?.focalLetterColor ?? DEFAULT_SETTINGS.FOCAL_LETTER_COLOR,
		}),
		[settings],
	);
}
