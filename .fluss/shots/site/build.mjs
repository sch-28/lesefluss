// Builds the website's privacy page alone into the app's dist: the whole website
// needs a database and its environment to answer a request.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const web = resolve(here, "../../../apps/web");
const outDir = resolve(web, "../capacitor/dist/site");
const resolveFrom = createRequire(join(web, "package.json")).resolve;
const load = (name) => import(pathToFileURL(resolveFrom(name)).href);

const { build } = await load("vite");
const { default: react } = await load("@vitejs/plugin-react");
const { default: tailwindcss } = await load("@tailwindcss/vite");

await build({
	configFile: false,
	root: web,
	envDir: false,
	publicDir: false,
	base: "/site/",
	resolve: {
		alias: { "~": join(web, "src") },
		// The entry sits outside the website, so its imports resolve from there.
		dedupe: ["react", "react-dom", "@tanstack/react-router"],
	},
	plugins: [react(), tailwindcss()],
	build: {
		outDir,
		emptyOutDir: true,
		minify: false,
		rollupOptions: {
			input: join(here, "page.tsx"),
			output: { entryFileNames: "page.js", assetFileNames: "[name][extname]" },
		},
	},
});

writeFileSync(
	join(outDir, "privacy.html"),
	`<!doctype html>
<html lang="en">
	<head>
		<meta charset="utf-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>Privacy - Lesefluss</title>
		<link rel="stylesheet" href="/site/page.css" />
		<script type="module" src="/site/page.js"></script>
	</head>
	<body class="flex min-h-screen flex-col bg-background text-foreground antialiased">
		<main id="root" class="flex flex-1 flex-col"></main>
	</body>
</html>
`,
);
