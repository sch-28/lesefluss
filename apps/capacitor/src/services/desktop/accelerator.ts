// Records the desktop's show-or-hide shortcut as an Electron accelerator, in the
// spelling apps/desktop/src/main/accelerator.ts accepts; the main process decides
// whether it may be used.

type KeyChord = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

const NAMED_KEYS: Record<string, string> = {
	Space: "Space",
	Tab: "Tab",
	Backspace: "Backspace",
	Delete: "Delete",
	Insert: "Insert",
	Enter: "Return",
	NumpadEnter: "Return",
	ArrowUp: "Up",
	ArrowDown: "Down",
	ArrowLeft: "Left",
	ArrowRight: "Right",
	Home: "Home",
	End: "End",
	PageUp: "PageUp",
	PageDown: "PageDown",
};

const MODIFIER_KEYS = new Set(["Control", "Alt", "Shift", "Meta", "AltGraph", "OS", "Super"]);

// By the physical key (`code`), so Ctrl+Alt+L is the same keys on every layout and
// Alt never turns the letter into a symbol.
function keyToken(code: string): string | null {
	const letter = /^Key([A-Z])$/.exec(code);
	if (letter) return letter[1];
	const digit = /^(?:Digit|Numpad)([0-9])$/.exec(code);
	if (digit) return digit[1];
	if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
	return NAMED_KEYS[code] ?? null;
}

/** null while only modifiers are held, or for a key that cannot be a shortcut. */
export function acceleratorFromKeyChord(chord: KeyChord): string | null {
	if (MODIFIER_KEYS.has(chord.key)) return null;
	const key = keyToken(chord.code);
	if (!key) return null;
	const modifiers = [
		chord.ctrlKey && "Control",
		chord.altKey && "Alt",
		chord.shiftKey && "Shift",
		chord.metaKey && "Super",
	].filter((m): m is string => typeof m === "string");
	return [...modifiers, key].join("+");
}

const CHIP_LABELS: Record<string, string> = {
	Control: "Ctrl",
	Return: "Enter",
	Up: "↑",
	Down: "↓",
	Left: "←",
	Right: "→",
	PageUp: "PgUp",
	PageDown: "PgDn",
};

/** The keycaps of an accelerator, e.g. `["Ctrl", "Alt", "L"]`. */
export function acceleratorChips(accelerator: string): string[] {
	if (!accelerator) return [];
	return accelerator.split("+").map((part) => CHIP_LABELS[part] ?? part);
}
