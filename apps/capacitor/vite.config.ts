/// <reference types="vitest/config" />
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
// Relative, not the package name: the config is bundled for Node, which cannot
// load the workspace package's TypeScript entry.
import { bookFileAccept } from "../../packages/book-import/src/utils/file-format";
import { engineCheckScript, MIN_CHROMIUM } from "../../packages/core/src/engine-support";
import { themeDefinition, withBootThemeCss, withBootThemes } from "./src/theme/registry";

// IMPORTANT: must be sql.js@1.11.0 - jeep-sqlite@2.8.0 was compiled against that
// version. Using a newer WASM causes a LinkError ("import object field 'I' is not a Function").
const sqlWasmCandidates = [
	// Explicit 1.11.0 pinned as a direct dep
	path.resolve(
		__dirname,
		"../../node_modules/.pnpm/sql.js@1.11.0/node_modules/sql.js/dist/sql-wasm.wasm",
	),
	// Local hoisted copy (yarn/npm)
	path.resolve(__dirname, "node_modules/sql.js/dist/sql-wasm.wasm"),
	// Nested inside jeep-sqlite
	path.resolve(__dirname, "node_modules/jeep-sqlite/node_modules/sql.js/dist/sql-wasm.wasm"),
];
const wasmFile = sqlWasmCandidates.find(fs.existsSync);
if (!wasmFile) throw new Error("sql-wasm.wasm (1.11.0) not found - run pnpm setup:web");

/**
 * The scripts that run before the app, as files under assets/: the /app CSP
 * allows no inline script. The old-engine check goes right after <meta charset>,
 * ahead of any app CSS or JS; the theme script where index.html names it.
 */
function bootScripts(): Plugin {
	const platform = process.env.WEB_BUILD
		? "web"
		: process.env.DESKTOP_BUILD
			? "desktop"
			: "android";
	const files = new Map<string, string>();
	let engineFile = "";
	let themeFile = "";
	const add = (name: string, source: string) => {
		const hash = createHash("sha256").update(source).digest("hex").slice(0, 8);
		const fileName = `assets/${name}-${hash}.js`;
		files.set(fileName, source);
		return fileName;
	};
	return {
		name: "boot-scripts",
		configResolved(config) {
			const syncUrl = loadEnv(config.mode, __dirname, "VITE_").VITE_SYNC_URL?.trim();
			const telemetryUrl = syncUrl && platform !== "web" ? `${syncUrl}/api/telemetry` : "";
			engineFile = add(
				"engine-check",
				engineCheckScript({ telemetryUrl, platform, shouldHideSplash: platform === "android" }),
			);
			themeFile = add(
				"theme",
				withBootThemes(fs.readFileSync(path.resolve(__dirname, "src/boot/theme.js"), "utf8")),
			);
		},
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const source = req.url?.startsWith(BASE) && files.get(req.url.slice(BASE.length));
				if (!source) return next();
				res.setHeader("Content-Type", "text/javascript");
				res.end(source);
			});
		},
		generateBundle() {
			for (const [fileName, source] of files) this.emitFile({ type: "asset", fileName, source });
		},
		transformIndexHtml: {
			order: "pre",
			handler(html, ctx) {
				// Only the app's page: dev also serves test harness pages through here.
				if (ctx.path !== "/index.html") return html;
				const charset = '<meta charset="UTF-8" />';
				if (!html.includes(charset)) throw new Error(`boot-scripts: index.html lost ${charset}`);
				if (!html.includes("%THEME_SCRIPT%"))
					throw new Error("boot-scripts: index.html lost %THEME_SCRIPT%");
				// After the charset: browsers only look for it in the first 1024 bytes.
				return withBootThemeCss(html)
					.replace(
						charset,
						`${charset}\n    <script vite-ignore src="${BASE}${engineFile}"></script>`,
					)
					.replace("%THEME_SCRIPT%", `${BASE}${themeFile}`)
					.replaceAll("%MIN_CHROMIUM%", String(MIN_CHROMIUM));
			},
		},
	};
}

const IS_WEB_BUILD = Boolean(process.env.WEB_BUILD);
const BASE = IS_WEB_BUILD ? "/app/" : "/";
// The service worker takes the share POST here (sw.js).
const SHARE_TARGET_PATH = "share-target";
// The light theme's background, so the launch screen matches first paint.
const MANIFEST_BACKGROUND = themeDefinition("light").background;

/**
 * Makes the web build installable: emits manifest.webmanifest and links it with
 * the Home Screen meta tags. Scope "/" keeps the website's /login and /account in
 * the app window (LESE-20.1). The Android build gets neither.
 */
function webAppManifest(): Plugin {
	const accept = bookFileAccept();
	const manifest = {
		id: BASE,
		name: "Lesefluss",
		short_name: "Lesefluss",
		description: "Read your books faster: RSVP, scroll and page reader, synced across devices.",
		lang: "en",
		start_url: BASE,
		scope: "/",
		display: "standalone",
		background_color: MANIFEST_BACKGROUND,
		theme_color: MANIFEST_BACKGROUND,
		// Opened files and shared ones land in the library, which imports them (share-intent-handler).
		file_handlers: [{ action: `${BASE}tabs/library`, accept }],
		share_target: {
			action: `${BASE}${SHARE_TARGET_PATH}`,
			method: "POST",
			enctype: "multipart/form-data",
			params: {
				files: [
					{
						name: "files",
						accept: [...Object.keys(accept), ...Object.values(accept).flat()],
					},
				],
			},
		},
		icons: [
			{ src: `${BASE}icons/icon-192.png`, sizes: "192x192", type: "image/png", purpose: "any" },
			{ src: `${BASE}icons/icon-512.png`, sizes: "512x512", type: "image/png", purpose: "any" },
			{
				src: `${BASE}icons/icon-maskable-512.png`,
				sizes: "512x512",
				type: "image/png",
				purpose: "maskable",
			},
		],
	};
	return {
		name: "web-app-manifest",
		apply: () => IS_WEB_BUILD,
		configureServer(server) {
			server.middlewares.use(`${BASE}manifest.webmanifest`, (_req, res) => {
				res.setHeader("Content-Type", "application/manifest+json");
				res.end(JSON.stringify(manifest));
			});
		},
		generateBundle() {
			this.emitFile({
				type: "asset",
				fileName: "manifest.webmanifest",
				source: `${JSON.stringify(manifest, null, "\t")}\n`,
			});
		},
		transformIndexHtml() {
			const meta = (name: string, content: string) => ({ tag: "meta", attrs: { name, content } });
			return [
				{ tag: "link", attrs: { rel: "manifest", href: `${BASE}manifest.webmanifest` } },
				meta("theme-color", MANIFEST_BACKGROUND),
				meta("mobile-web-app-capable", "yes"),
				meta("apple-mobile-web-app-capable", "yes"),
				meta("apple-mobile-web-app-title", "Lesefluss"),
				// Not black-translucent: its white text cannot change at runtime and vanishes
				// on the light themes. With default, iOS paints the bar in theme-color.
				meta("apple-mobile-web-app-status-bar-style", "default"),
			].map((tag) => ({
				...tag,
				// Ahead of the theme script, which repaints it from the saved theme.
				injectTo: tag.attrs.name === "theme-color" ? ("head-prepend" as const) : ("head" as const),
			}));
		},
	};
}

const PDFJS_ROOT = path.resolve(__dirname, "node_modules/pdfjs-dist");
const PDFJS_VERSION: string = JSON.parse(
	fs.readFileSync(path.join(PDFJS_ROOT, "package.json"), "utf8"),
).version;
/** Mirrored in pdf-assets.ts. Versioned, so a pdf.js upgrade never reads an old file from a cache. */
const PDFJS_ASSET_DIR = `pdfjs/${PDFJS_VERSION}/`;

/**
 * pdf.js's CMaps, standard fonts, ICC profile and image decoders, as files under
 * PDFJS_ASSET_DIR, fetched only when a PDF needs one. Left out: the QuickJS
 * scripting engine and the JS fallbacks of the wasm decoders.
 */
function pdfjsAssets(): Plugin {
	const wanted = (dir: string, name: string) =>
		dir !== "wasm" ||
		(!name.toLowerCase().includes("quickjs") &&
			(name.startsWith("LICENSE") || name.endsWith(".wasm")));
	const files = new Map<string, string>();
	for (const dir of ["cmaps", "standard_fonts", "iccs", "wasm"]) {
		for (const name of fs.readdirSync(path.join(PDFJS_ROOT, dir))) {
			if (wanted(dir, name)) {
				files.set(`${PDFJS_ASSET_DIR}${dir}/${name}`, path.join(PDFJS_ROOT, dir, name));
			}
		}
	}
	return {
		name: "pdfjs-assets",
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const file =
					req.url?.startsWith(BASE) && files.get(req.url.slice(BASE.length).split("?")[0]);
				if (!file) return next();
				res.setHeader(
					"Content-Type",
					file.endsWith(".wasm") ? "application/wasm" : "application/octet-stream",
				);
				fs.createReadStream(file).pipe(res);
			});
		},
		generateBundle() {
			for (const [fileName, file] of files) {
				this.emitFile({ type: "asset", fileName, source: fs.readFileSync(file) });
			}
		},
	};
}

/**
 * Writes the web build's service worker (LESE-20.7): the template in
 * src/service-worker/sw.js, preceded by every file of the build with a content
 * revision, so a deploy re-downloads only what changed. Runs after the public
 * dir is copied, which the bundle hooks don't see. The pdf.js files are not
 * precached but kept once used (`lazy`): most readers never open a PDF.
 */
function serviceWorker(): Plugin {
	let outDir = "";
	return {
		name: "service-worker",
		apply: (_config, env) => IS_WEB_BUILD && env.command === "build",
		configResolved(config) {
			outDir = path.resolve(config.root, config.build.outDir);
		},
		closeBundle() {
			const files = fs
				.readdirSync(outDir, { recursive: true, withFileTypes: true })
				.filter((entry) => entry.isFile())
				.map((entry) => path.join(entry.parentPath, entry.name))
				.filter((file) => file !== path.join(outDir, "sw.js"))
				.filter((file) => !file.startsWith(path.join(outDir, PDFJS_ASSET_DIR)))
				.sort()
				.map((file) => {
					const rev = createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 16);
					const url = BASE + path.relative(outDir, file).split(path.sep).join("/");
					return [url, rev] as const;
				});
			const version = createHash("sha256").update(JSON.stringify(files)).digest("hex").slice(0, 16);
			const lazy = `${BASE}${PDFJS_ASSET_DIR}`;
			const precache = JSON.stringify({ version, base: BASE, files, lazy });
			const template = fs.readFileSync(path.resolve(__dirname, "src/service-worker/sw.js"), "utf8");
			fs.writeFileSync(
				path.join(outDir, "sw.js"),
				`self.__LESEFLUSS_PRECACHE = ${precache};\n${template}`,
			);
		},
	};
}

export default defineConfig({
	base: BASE,
	resolve: {
		alias: {
			"@": path.resolve(__dirname, "src"),
		},
	},
	plugins: [
		tanstackRouter({
			target: "react",
			autoCodeSplitting: true,
			routesDirectory: path.resolve(__dirname, "src/routes"),
			generatedRouteTree: path.resolve(__dirname, "src/routeTree.gen.ts"),
		}),
		react(),
		tailwindcss(),
		bootScripts(),
		webAppManifest(),
		serviceWorker(),
		pdfjsAssets(),
		// Serve sql-wasm.wasm at any path ending in /sql-wasm.wasm during dev.
		// jeep-sqlite resolves the path relative to its own script URL, which
		// can vary, so we intercept all requests for this filename.
		{
			name: "serve-sql-wasm",
			configureServer(server) {
				server.middlewares.use((req, res, next) => {
					if (req.url?.endsWith("sql-wasm.wasm")) {
						res.setHeader("Content-Type", "application/wasm");
						fs.createReadStream(wasmFile).pipe(res);
						return;
					}
					next();
				});
			},
		},
	],
	root: "./src",
	envDir: "..",
	// publicDir is relative to root (./src) → apps/capacitor/public
	// sql-wasm.wasm lives at public/assets/sql-wasm.wasm for production builds
	publicDir: "../public",
	// The e2e run's server (E2E_SERVER, set by playwright.config.ts) bundles every
	// dependency up front and doesn't hot-reload: a dependency found mid-run, or a
	// file saved during one, would reload every open page and fail its test.
	optimizeDeps: {
		// Pre-bundling moves the package away from its sqlite3.wasm, which it finds by its own URL.
		exclude: ["@sqlite.org/sqlite-wasm"],
		...(process.env.E2E_SERVER
			? { entries: ["**/*.{ts,tsx}", "!**/__tests__/**", "!**/*.test.*"] }
			: {}),
	},
	worker: { format: "es" },
	server: {
		port: 3001,
		open: true,
		host: true,
		hmr: process.env.E2E_SERVER ? false : undefined,
	},
	build: {
		outDir: "../dist",
		minify: false,
		emptyOutDir: true,
	},
	// Vitest uses this. `root: __dirname` overrides the dev-server `root: "./src"`
	// above so test resolution is anchored at apps/capacitor/, not apps/capacitor/src.
	// Live (network-touching) tests are excluded here and run via `pnpm test:live`
	// against `vitest.live.config.ts`; integration tests via `pnpm test:integration`.
	test: {
		root: __dirname,
		environment: "happy-dom",
		globals: true,
		include: ["src/**/*.{test,spec}.{ts,tsx}", "scripts/**/*.test.mjs"],
		exclude: ["**/node_modules/**", "**/*.live.test.ts", "**/*.integration.test.ts"],
		setupFiles: ["src/test/setup.ts"],
	},
});
