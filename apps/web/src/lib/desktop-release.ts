import { createServerFn } from "@tanstack/react-start";
import { DESKTOP_BUILDS, DESKTOP_RELEASE } from "~/components/desktop-section";

const RELEASES_API = "https://api.github.com/repos/sch-28/lesefluss/releases?per_page=10";
// Unauthenticated GitHub API calls are capped at 60 an hour per server IP.
const TTL_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 5_000;

type GithubRelease = {
	tag_name?: unknown;
	draft?: unknown;
	prerelease?: unknown;
	assets?: { name?: unknown }[];
};

/**
 * The newest published release that carries every desktop file, so a link never
 * points at a release whose desktop jobs failed or are still running.
 */
export function newestDesktopRelease(releases: unknown): string | null {
	if (!Array.isArray(releases)) return null;
	for (const release of releases as GithubRelease[]) {
		if (release.draft || release.prerelease || typeof release.tag_name !== "string") continue;
		const version = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
		if (!version) continue;
		const names = new Set((release.assets ?? []).map((asset) => asset.name));
		if (DESKTOP_BUILDS.every((build) => names.has(build.file(version)))) return version;
	}
	return null;
}

// A failed ask is cached as well, so a GitHub outage or rate limit is not asked again on every page load.
let cache: { at: number; version: string | null } | null = null;
let lastKnown: string | null = null;
let inflight: Promise<string | null> | null = null;

async function fetchNewest(): Promise<string | null> {
	try {
		const res = await fetch(RELEASES_API, {
			headers: { accept: "application/vnd.github+json", "user-agent": "lesefluss-web" },
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!res.ok) return null;
		return newestDesktopRelease(await res.json());
	} catch {
		return null;
	}
}

/** Falls back to the last version found, then to DESKTOP_RELEASE, when GitHub cannot be asked. */
export async function desktopRelease(): Promise<string | null> {
	if (!cache || Date.now() - cache.at >= TTL_MS) {
		if (!inflight) {
			inflight = fetchNewest().finally(() => {
				inflight = null;
			});
		}
		const version = await inflight;
		cache = { at: Date.now(), version };
		if (version) lastKnown = version;
	}
	return cache.version ?? lastKnown ?? DESKTOP_RELEASE;
}

export const getDesktopRelease = createServerFn({ method: "GET" }).handler(desktopRelease);
