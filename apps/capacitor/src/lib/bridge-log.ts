/** Long enough to tell values apart in the log, short of a file's bytes. */
const KEPT_CHARS = 120;
const DEPTH = 4;

type BridgeLog = {
	logToNative?: (call: unknown) => void;
	logFromNative?: (result: unknown) => void;
};

/**
 * Capacitor's bridge log, on in debug builds, hands each plugin call and result
 * to the console, which keeps what it is given for DevTools for as long as the
 * page lives. A backup's base64 pieces then stayed in memory until the app
 * closed. The log gets a copy with long strings cut short instead.
 */
export function shortenBridgeLog(target: Window = window): void {
	const cap = (target as Window & { Capacitor?: BridgeLog }).Capacitor;
	if (!cap) return;
	for (const name of ["logToNative", "logFromNative"] as const) {
		const log = cap[name];
		if (typeof log === "function") cap[name] = (entry: unknown) => log(shortened(entry));
	}
}

export function shortened(value: unknown, depth = 0): unknown {
	if (typeof value === "string") {
		if (value.length <= KEPT_CHARS) return value;
		// Joined, not sliced: a V8 slice is a view that keeps the whole string alive.
		const head = Array.from(value.slice(0, KEPT_CHARS)).join("");
		return `${head}… (${value.length} chars)`;
	}
	if (!value || typeof value !== "object") return value;
	if (ArrayBuffer.isView(value)) return `(${value.byteLength} bytes)`;
	if (depth >= DEPTH) return Array.isArray(value) ? "[…]" : "{…}";
	if (Array.isArray(value)) return value.map((item) => shortened(item, depth + 1));
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [key, shortened(item, depth + 1)]),
	);
}
