// The accelerators the show-or-hide shortcut may take, lifted from spielfluss
// (packages/shared/src/accelerator.ts). The recorder in
// apps/capacitor/src/services/desktop/accelerator.ts produces the same spellings;
// this side decides, so a string from the page never reaches globalShortcut unchecked.

const MODIFIER_ORDER = ["Control", "Alt", "Shift", "Super"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

const KEY_TOKENS = new Set([
	...Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)),
	...Array.from({ length: 10 }, (_, i) => String(i)),
	...Array.from({ length: 24 }, (_, i) => `F${i + 1}`),
	"Space",
	"Tab",
	"Backspace",
	"Delete",
	"Insert",
	"Return",
	"Up",
	"Down",
	"Left",
	"Right",
	"Home",
	"End",
	"PageUp",
	"PageDown",
]);

// Shift alone would swallow every capital letter typed anywhere on the desktop.
const HOLDING_MODIFIERS: readonly Modifier[] = ["Control", "Alt", "Super"];

// A global grab wins over every other app: these would take copy, paste, undo or
// window switching away from the whole desktop while Lesefluss runs.
const RESERVED = new Set([
	...["A", "C", "F", "N", "P", "Q", "S", "T", "V", "W", "X", "Y", "Z"].map((k) => `Control+${k}`),
	"Control+Space",
	"Control+Tab",
	"Control+Backspace",
	"Control+Delete",
	"Control+Return",
	"Control+Alt+Delete",
	"Alt+Tab",
	"Alt+Space",
	"Alt+Return",
	"Alt+F4",
	"Alt+Left",
	"Alt+Right",
]);

function isWellFormed(value: string): boolean {
	const parts = value.split("+");
	if (parts.length < 2) return false;
	const modifiers = parts.slice(0, -1);
	if (!KEY_TOKENS.has(parts.at(-1) ?? "")) return false;
	if (modifiers.some((m) => !(MODIFIER_ORDER as readonly string[]).includes(m))) return false;
	// One spelling per combination, so a stored value compares as a string.
	const canonical = MODIFIER_ORDER.filter((m) => modifiers.includes(m));
	if (canonical.join("+") !== modifiers.join("+")) return false;
	return HOLDING_MODIFIERS.some((m) => modifiers.includes(m));
}

export function isValidAccelerator(value: string): boolean {
	return isWellFormed(value) && !RESERVED.has(value);
}

const HYPRLAND_MODIFIERS: Record<Modifier, string> = {
	Control: "CTRL",
	Alt: "ALT",
	Shift: "SHIFT",
	Super: "SUPER",
};

// Hyprland names keys by their xkb keysym.
const HYPRLAND_KEYS: Record<string, string> = {
	Space: "space",
	Backspace: "BackSpace",
	PageUp: "Page_Up",
	PageDown: "Page_Down",
};

/** A line for hyprland.conf that runs `command`; null for anything not an accelerator. */
export function hyprlandBindLine(accelerator: string, command: string): string | null {
	// hyprlang expands $name even inside quotes and starts a comment at #, unless written ##.
	if (!isWellFormed(accelerator) || /[\r\n$]/.test(command)) return null;
	const parts = accelerator.split("+");
	const key = parts.at(-1) ?? "";
	const modifiers = parts.slice(0, -1).map((m) => HYPRLAND_MODIFIERS[m as Modifier]);
	const exec = command.replaceAll("#", "##");
	return `bind = ${modifiers.join(" ")}, ${HYPRLAND_KEYS[key] ?? key}, exec, ${exec}`;
}
