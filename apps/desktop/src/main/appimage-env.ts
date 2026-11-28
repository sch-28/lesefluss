// An AppImage rewrites the environment to point at its own mount: replaced vars
// (LD_LIBRARY_PATH, GTK_PATH, ...) hold only AppImage paths, and list vars (PATH,
// XDG_DATA_DIRS, ...) get AppImage entries prepended. A browser started through
// xdg-open inherits them and silently fails to launch. Scrub by origin: drop
// every entry inside $APPDIR, so prepended vars keep their system entries.
// Refs: AppImageKit#922, AppImageKit#616, tauri#10617.

export type EnvOp = { op: "keep" } | { op: "remove" } | { op: "set"; value: string };

export function scrubAppimageVar(appdir: string, value: string): EnvOp {
	if (!value.includes(appdir)) return { op: "keep" };
	const kept = value.split(":").filter((entry) => entry !== "" && !entry.startsWith(appdir));
	if (kept.length === 0) return { op: "remove" };
	return { op: "set", value: kept.join(":") };
}

// Returns a copy of `env` safe for spawning processes that must escape the
// AppImage mount.
export function scrubbedEnv(
	appdir: string,
	env: Record<string, string | undefined>,
): Record<string, string | undefined> {
	const out: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value === undefined) continue;
		const op = scrubAppimageVar(appdir, value);
		if (op.op === "keep") out[key] = value;
		else if (op.op === "set") out[key] = op.value;
		// "remove": omit the key entirely.
	}
	return out;
}

/** Only web pages leave the app; mailto: and others stay out until the app needs them. */
export function isAllowedExternalUrl(url: string): boolean {
	try {
		const { protocol } = new URL(url);
		return protocol === "https:" || protocol === "http:";
	} catch {
		return false;
	}
}
