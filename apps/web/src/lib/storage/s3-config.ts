// Imported by vite.config.ts (through csp.ts) and by scripts/s3-probe.mjs under Node's
// type stripping: no runtime imports, and type-only imports only.
import type { SigV4Credentials } from "../blobs/sigv4";

export type S3Addressing = "virtual" | "path";

/**
 * `sha256`: parts carry `x-amz-checksum-sha256`, so the store refuses other bytes.
 * `server`: the store is sent no checksum header, and the server hashes the
 * finished object itself. The default for `S3_*`: Hetzner accepts a part with a
 * wrong checksum and refuses to complete one with checksums (probe, 2026-12-04).
 */
export type S3Checksums = "sha256" | "server";

export type S3Config = {
	/** Scheme and host only, e.g. `https://fsn1.your-objectstorage.com`. */
	endpoint: string;
	region: string;
	bucket: string;
	addressing: S3Addressing;
	checksums: S3Checksums;
	credentials: SigV4Credentials;
};

type Env = Record<string, string | undefined>;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** https only; plain http only on this machine, for a local fake store. */
function endpointOrigin(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.username || url.password || url.search || url.hash) return null;
	if (url.pathname !== "/" && url.pathname !== "") return null;
	// URL accepts `;`, `,` and `*` in a host; the origin goes into the CSP.
	if (!/^([a-z0-9.-]+|\[::1\])$/.test(url.hostname)) return null;
	if (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
		return url.origin;
	}
	return null;
}

const BUCKET = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION = /^[a-z0-9-]{1,32}$/;

/**
 * The object store behind synced images and original files, from `S3_*`, else
 * from the older `R2_*` (Cloudflare R2: path style, region `auto`). Null when
 * neither is complete or a value is malformed: the server runs, and the routes
 * that need the store refuse. `problem` names the variable, never its value.
 */
export function s3ConfigFromEnv(env: Env): { config: S3Config | null; problem: string | null } {
	const accessKeyId = env.S3_ACCESS_KEY_ID;
	const secretAccessKey = env.S3_SECRET_ACCESS_KEY;
	if (Object.keys(env).some((name) => name.startsWith("S3_") && env[name])) {
		if (!env.S3_ENDPOINT || !env.S3_BUCKET || !env.S3_REGION || !accessKeyId || !secretAccessKey) {
			return {
				config: null,
				problem:
					"S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are all needed",
			};
		}
		const endpoint = endpointOrigin(env.S3_ENDPOINT);
		if (!endpoint) return { config: null, problem: "S3_ENDPOINT is not an https origin" };
		if (!REGION.test(env.S3_REGION)) return { config: null, problem: "S3_REGION is malformed" };
		if (!BUCKET.test(env.S3_BUCKET)) return { config: null, problem: "S3_BUCKET is malformed" };
		const addressing = env.S3_ADDRESSING || "virtual";
		if (addressing !== "virtual" && addressing !== "path") {
			return { config: null, problem: 'S3_ADDRESSING must be "virtual" or "path"' };
		}
		// The store's wildcard certificate covers one label in front of the endpoint host.
		if (addressing === "virtual" && env.S3_BUCKET.includes(".")) {
			return { config: null, problem: 'S3_BUCKET with a dot needs S3_ADDRESSING "path"' };
		}
		const checksums = env.S3_CHECKSUMS || "server";
		if (checksums !== "sha256" && checksums !== "server") {
			return { config: null, problem: 'S3_CHECKSUMS must be "sha256" or "server"' };
		}
		return {
			config: {
				endpoint,
				region: env.S3_REGION,
				bucket: env.S3_BUCKET,
				addressing,
				checksums,
				credentials: { accessKeyId, secretAccessKey },
			},
			problem: null,
		};
	}
	const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
	if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET) {
		return { config: null, problem: null };
	}
	if (!/^[a-z0-9]+$/i.test(R2_ACCOUNT_ID)) {
		return { config: null, problem: "R2_ACCOUNT_ID is malformed" };
	}
	if (!BUCKET.test(R2_BUCKET)) return { config: null, problem: "R2_BUCKET is malformed" };
	return {
		config: {
			endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
			region: "auto",
			bucket: R2_BUCKET,
			addressing: "path",
			checksums: "sha256",
			credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
		},
		problem: null,
	};
}

/** The origin the browser talks to for presigned URLs: the bucket's own host when virtual-hosted. */
export function storageOrigin(
	config: Pick<S3Config, "endpoint" | "bucket" | "addressing">,
): string {
	if (config.addressing === "path") return config.endpoint;
	const url = new URL(config.endpoint);
	return `${url.protocol}//${config.bucket}.${url.host}`;
}

/**
 * The storage origin from the env without the keys, for the build: the CSP is fixed
 * there, and the keys stay out of the image. Empty when the env names no store.
 */
export function storageOriginFromEnv(env: Env): string {
	const keys =
		env.S3_ENDPOINT || env.S3_BUCKET
			? { S3_ACCESS_KEY_ID: "build", S3_SECRET_ACCESS_KEY: "build" }
			: { R2_ACCESS_KEY_ID: "build", R2_SECRET_ACCESS_KEY: "build" };
	const { config } = s3ConfigFromEnv({ ...env, ...keys });
	return config ? storageOrigin(config) : "";
}

export function objectUrl(
	config: Pick<S3Config, "endpoint" | "bucket" | "addressing">,
	key: string,
): URL {
	return config.addressing === "path"
		? new URL(`${config.endpoint}/${config.bucket}/${key}`)
		: new URL(`${storageOrigin(config)}/${key}`);
}
