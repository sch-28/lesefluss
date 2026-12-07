import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, loadEnv } from "vite";
import { appCsp, cspOriginsFromEnv, siteCsp } from "./src/lib/csp";

export default defineConfig(({ mode }) => {
	const env = loadEnv(mode, process.cwd(), "");
	// The headers are fixed at build: S3_ENDPOINT, S3_REGION and S3_BUCKET must be set for the build too.
	const { origins, storageEnvIncomplete } = cspOriginsFromEnv(env);
	if (storageEnvIncomplete) {
		console.warn(
			"[csp] the S3_* (or R2_*) build env is incomplete or malformed: /app allows no object store",
		);
	}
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
