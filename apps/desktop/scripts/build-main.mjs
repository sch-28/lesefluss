// Bundles main and preload into self-contained CJS: everything but electron is
// inlined, so the package ships no node_modules.
import { build, context } from "esbuild";

const watch = process.argv.includes("--watch");

// The sync server's object store origin, as its presigned URLs name it (the web
// server's S3_* env); without it the app cannot reach synced images or files.
const storageOrigin = process.env.LESEFLUSS_STORAGE_ORIGIN || "";
if (!storageOrigin)
	console.warn("[build-main] LESEFLUSS_STORAGE_ORIGIN unset: no object store in the CSP");

const options = {
	entryPoints: {
		main: "src/main/index.ts",
		preload: "src/preload/index.ts",
		"db-worker": "src/main/db-worker.ts",
	},
	bundle: true,
	platform: "node",
	format: "cjs",
	external: ["electron"],
	sourcemap: true,
	outdir: "dist-electron",
	outExtension: { ".js": ".cjs" },
	define: {
		"process.env.NODE_ENV": watch ? '"development"' : '"production"',
		// Must match the server the embedded app was built for (build-capacitor-embed.sh).
		__SYNC_URL__: JSON.stringify(process.env.LESEFLUSS_SYNC_URL || "https://lesefluss.app"),
		__CATALOG_URL__: JSON.stringify(
			process.env.LESEFLUSS_CATALOG_URL || "https://catalog.lesefluss.app",
		),
		__STORAGE_ORIGIN__: JSON.stringify(storageOrigin),
	},
};

if (watch) {
	const ctx = await context(options);
	await ctx.watch();
	console.log("[build-main] watching src/ ...");
} else {
	await build(options);
	console.log("[build-main] dist-electron/ written");
}
