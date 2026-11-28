const REDACTED = "[redacted]";

// Secrets of connections this launch has loaded or saved, so a message that
// quotes one verbatim (a server echoing a key back) is scrubbed too.
const knownSecrets = new Set<string>();

// Short values would scrub ordinary words out of every message.
export const MIN_SECRET_LENGTH = 6;

export function registerSecret(value: string | null | undefined): void {
	if (value && value.length >= MIN_SECRET_LENGTH) knownSecrets.add(value);
}

// Shapes ordinary text never takes, so a toast can run through them.
const STRUCTURAL: [RegExp, string][] = [
	// scheme://user:pass@host -> scheme://host
	[/([a-z][a-z0-9+.-]*:\/\/)[^/?#\s@]*@/gi, "$1"],
	// Presigned-URL query parameters: X-Amz-Signature, X-Amz-Credential, X-Amz-Security-Token...
	[/(x-amz-[a-z-]+=)[^&\s"']*/gi, `$1${REDACTED}`],
	// Authorization: <anything>, as a header line or a JSON field.
	[/(authorization["']?\s*[:=]\s*["']?)[^"'\n\r]*/gi, `$1${REDACTED}`],
	[/(AWS4-HMAC-SHA256\s+)[^"'\n\r]*/g, `$1${REDACTED}`],
];

const PATTERNS: [RegExp, string][] = [
	...STRUCTURAL,
	// 16+: a real token, not "Basic Economics".
	[/\b(Basic|Bearer)\s+[A-Za-z0-9+/=._~-]{16,}/g, `$1 ${REDACTED}`],
	[/([?&](?:api_?key|apikey|auth|key)=)[^&\s"']*/gi, `$1${REDACTED}`],
	[
		/((?:password|passwd|secret(?:AccessKey)?|access_?key(?:_?id)?|accessKeyId|token)["']?\s*[:=]\s*["']?)[^&\s"',}]+/gi,
		`$1${REDACTED}`,
	],
];

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Strips what could unlock a user's storage from telemetry and a synced label:
 * userinfo in addresses, presigned-URL signatures, Authorization values,
 * password-like fields and every secret of a connection loaded this launch.
 */
export function redactLocator(text: string): string {
	let out = text;
	for (const secret of knownSecrets) {
		if (out.includes(secret)) out = out.replace(new RegExp(escapeRegExp(secret), "g"), REDACTED);
	}
	for (const [pattern, replacement] of PATTERNS) out = out.replace(pattern, replacement);
	return out;
}

/** Only the structural shapes, for text a user reads: a book called "The Secret" stays intact. */
export function redactAddresses(text: string): string {
	let out = text;
	for (const [pattern, replacement] of STRUCTURAL) out = out.replace(pattern, replacement);
	return out;
}

const MAX_DEPTH = 6;
const SENSITIVE_KEY = /password|passwd|secret|accesskey|authorization|credential|token$/i;

/** `redactLocator` over every string in a JSON-like value. */
export function redactDeep<T>(value: T, depth = 0): T {
	if (typeof value === "string") return redactLocator(value) as T;
	if (value === null || typeof value !== "object" || value instanceof Date) return value;
	if (depth >= MAX_DEPTH) return REDACTED as T;
	if (Array.isArray(value)) return value.map((v) => redactDeep(v, depth + 1)) as T;
	const out: Record<string, unknown> = {};
	for (const [key, v] of Object.entries(value)) {
		out[key] =
			SENSITIVE_KEY.test(key) && typeof v === "string" ? REDACTED : redactDeep(v, depth + 1);
	}
	return out as T;
}
