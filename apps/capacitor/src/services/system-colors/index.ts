import { Capacitor, registerPlugin } from "@capacitor/core";
import { type CustomThemeColors, HEX_COLOR_REGEX, type ThemeSide } from "@lesefluss/core";

export type SystemColors = Record<ThemeSide, CustomThemeColors>;

/** Empty below Android 12 (API 31), which has no dynamic colours. */
type SystemColorsPlugin = { getColors(): Promise<Partial<SystemColors>> };

const SystemColorsNative = registerPlugin<SystemColorsPlugin>("SystemColors");

function isColors(value: unknown): value is CustomThemeColors {
	if (!value || typeof value !== "object") return false;
	const colors = value as Record<string, unknown>;
	return ["background", "foreground", "surface", "accent"].every(
		(key) => typeof colors[key] === "string" && HEX_COLOR_REGEX.test(colors[key] as string),
	);
}

export function canHaveSystemColors(): boolean {
	return Capacitor.getPlatform() === "android";
}

/** Null on the web, below Android 12 and on native shells built before the plugin existed. */
export async function readSystemColors(): Promise<SystemColors | null> {
	if (!canHaveSystemColors()) return null;
	try {
		const { light, dark } = await SystemColorsNative.getColors();
		return isColors(light) && isColors(dark) ? { light, dark } : null;
	} catch {
		return null;
	}
}
