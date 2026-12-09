import { useMatches } from "@tanstack/react-router";

const FULL_SCREEN_PREFIXES = ["/onboarding", "/install", "/speed-test", "/tabs/reader"];

/**
 * Read from the rendered matches, not the location: the location moves as soon
 * as a navigation starts, while the outgoing page still renders until the new
 * route's loader is done. Switching the shell then would re-mount that page
 * without its shell for a frame (LESE-408).
 */
export function useIsFullScreen(): boolean {
	return useMatches({
		select: (matches) => {
			const pathname = matches.at(-1)?.pathname ?? "";
			return FULL_SCREEN_PREFIXES.some((prefix) => pathname.startsWith(prefix));
		},
	});
}
