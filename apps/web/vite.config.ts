import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import { appCsp, siteCsp } from "./src/lib/csp";
import { storageOriginFromEnv } from "./src/lib/storage/s3-config";

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), "");
	const UMAMI_URL = env.UMAMI_URL ?? "";
	const BETTER_AUTH_URL = env.BETTER_AUTH_URL ?? "";
	const CATALOG_URL = env.CATALOG_URL || "https://catalog.lesefluss.app";
	const sentryDsn = env.VITE_SENTRY_DSN || env.SENTRY_DSN || "";
	let sentryOrigin = "";
	try {
		sentryOrigin = sentryDsn ? new URL(sentryDsn).origin : "";
	} catch {
		sentryOrigin = "";
	}
	// The headers are fixed at build: S3_ENDPOINT, S3_REGION and S3_BUCKET must be set for the build too.
	const storageOrigin = storageOriginFromEnv(env);
	if (!storageOrigin && Object.keys(env).some((name) => /^(S3|R2)_/.test(name) && env[name])) {
		console.warn(
			"[csp] the S3_* (or R2_*) build env is incomplete or malformed: /app allows no object store",
		);
	}

	const origins = {
		umamiUrl: UMAMI_URL,
		betterAuthUrl: BETTER_AUTH_URL,
		catalogUrl: CATALOG_URL,
		sentryOrigin,
		storageOrigin,
	};
	const csp = siteCsp(origins);

	const securityHeaders = {
		"strict-transport-security": "max-age=31536000; includeSubDomains",
		"x-content-type-options": "nosniff",
		"x-frame-options": "DENY",
		"referrer-policy": "strict-origin-when-cross-origin",
		"permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
		"content-security-policy": csp,
	};

	const appSecurityHeaders = {
		...securityHeaders,
		"content-security-policy": appCsp(origins),
	};

	return {
		server: {
			port: 3000,
		},
		resolve: {
			tsconfigPaths: true,
		},
		plugins: [
			tailwindcss(),
			tanstackStart({
				srcDirectory: "src",
			}),
			viteReact(),
			nitro({
				preset: "node-server",
				routeRules: {
					"/**": { headers: securityHeaders },
					"/app/**": { headers: appSecurityHeaders },
					// The browser checks the worker for a new deploy; a cached copy would hide it.
					"/app/sw.js": { headers: { ...appSecurityHeaders, "cache-control": "no-cache" } },
				},
			}),
		],
	};
});
