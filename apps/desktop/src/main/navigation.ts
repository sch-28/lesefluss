/** Whether a navigation stays inside the app: its own origin, or the dev server in a dev run. */
export function isAppNavigation(
	url: string,
	appOrigin: string,
	devUrl: string | undefined,
): boolean {
	let target: URL;
	try {
		target = new URL(url);
	} catch {
		return false;
	}
	if (`${target.protocol}//${target.host}` === appOrigin) return true;
	if (!devUrl) return false;
	try {
		const dev = new URL(devUrl);
		return target.protocol === dev.protocol && target.host === dev.host;
	} catch {
		return false;
	}
}

export function isWebUrl(url: string): boolean {
	return url.startsWith("https://") || url.startsWith("http://");
}
