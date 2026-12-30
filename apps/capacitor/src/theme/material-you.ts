import type { ThemeSide } from "@lesefluss/core";
import { useEffect, useState } from "react";
import { useIsForeground } from "../hooks/use-is-foreground";
import {
	canHaveSystemColors,
	readSystemColors,
	type SystemColors,
} from "../services/system-colors";
import type { CustomTheme } from "./custom-theme";

/** Not custom ids: they sync as built-in-shaped ids, and a device without the colours shows its side's default. */
export const MATERIAL_YOU_IDS: Record<ThemeSide, string> = {
	light: "material-you-light",
	dark: "material-you-dark",
};

export const MATERIAL_YOU_NAME = "Material You";

export function materialYouThemes(colors: SystemColors | null): readonly CustomTheme[] {
	if (!colors) return [];
	return (["light", "dark"] as const).map((side) => ({
		id: MATERIAL_YOU_IDS[side],
		name: MATERIAL_YOU_NAME,
		mode: side,
		colors: colors[side],
	}));
}

const NONE: readonly CustomTheme[] = [];

/**
 * The themes the device's own colours make, read again as the app comes and goes,
 * since a new wallpaper changes them. Undefined until the first read.
 */
export function useSystemThemes(): readonly CustomTheme[] | undefined {
	const [themes, setThemes] = useState<readonly CustomTheme[] | undefined>(
		canHaveSystemColors() ? undefined : NONE,
	);
	const isForeground = useIsForeground();
	// biome-ignore lint/correctness/useExhaustiveDependencies: each trip to or from the front reads again
	useEffect(() => {
		if (!canHaveSystemColors()) return;
		let isCurrent = true;
		void readSystemColors().then((colors) => {
			if (!isCurrent) return;
			setThemes((before) => {
				const next = materialYouThemes(colors);
				return before && JSON.stringify(before) === JSON.stringify(next) ? before : next;
			});
		});
		return () => {
			isCurrent = false;
		};
	}, [isForeground]);
	return themes;
}
