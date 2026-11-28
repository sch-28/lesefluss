import path from "node:path";

/**
 * The file under dist/ an app:// path serves, or null for the SPA fallback
 * (index.html): a history-routed path, a missing file, or one that escapes dist/.
 */
export function resolveAppFile(
	distDir: string,
	pathname: string,
	exists: (file: string) => boolean,
): string | null {
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return null;
	}
	const resolved = path.join(distDir, path.normalize(decoded));
	if (!resolved.startsWith(distDir + path.sep)) return null;
	if (path.extname(resolved) === "" || !exists(resolved)) return null;
	return resolved;
}
