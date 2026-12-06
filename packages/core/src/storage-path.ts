import type { ConnectorKind } from "./sync";

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

function decodedOrRaw(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}

function hasUnsafeSegment(path: string): boolean {
	return path.split("/").some((segment) => segment === "" || segment === "." || segment === "..");
}

/**
 * Whether a place's path stays a plain file path, encoded or not: no scheme,
 * backslash, or empty, "." or ".." segment. An OPDS place is a catalog path
 * (one leading and one trailing "/" allowed) before its query and entry; staying inside the folder or
 * the catalog is the source's own check (`fileAt`).
 */
export function isSafeStoragePath(path: string | null | undefined, kind: ConnectorKind): boolean {
	if (!path) return false;
	const target =
		kind === "opds" ? (path.split(/[?#]/, 1)[0] ?? "").replace(/^\//, "").replace(/\/$/, "") : path;
	return [target, decodedOrRaw(target)].every(
		(form) => !form.includes("\\") && !SCHEME.test(form) && !hasUnsafeSegment(form),
	);
}
