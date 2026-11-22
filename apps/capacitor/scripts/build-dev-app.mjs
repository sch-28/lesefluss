// The dev build (LESE-134.9): `pnpm build:dev-app --server <url> [--install]`.
// Builds the web app with the dev marker and the given sync server, then the
// Android debug APK as app.lesefluss.dev, which installs beside the release app.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
export const APK = join(APP_DIR, "android/app/build/outputs/apk/debug/app-debug.apk");

/** The options, or an error text; the server is required so a dev build never syncs with whatever .env names. */
export function parseArgs(argv) {
	let server = null;
	let isInstall = false;
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--server") server = argv[++i] ?? null;
		else if (argv[i] === "--install") isInstall = true;
		else return { error: `unknown argument: ${argv[i]}` };
	}
	if (!server) return { error: "missing --server <url> (the sync server the dev build talks to)" };
	let url;
	try {
		url = new URL(server);
	} catch {
		return { error: `not a URL: ${server}` };
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		return { error: `not an http(s) URL: ${server}` };
	}
	return { server: url.origin, isInstall };
}

export function devBuildEnv(server, env = process.env) {
	return { ...env, VITE_APP_VARIANT: "dev", VITE_SYNC_URL: server };
}

function run(command, args, options) {
	console.log(`> ${command} ${args.join(" ")}`);
	const result = spawnSync(command, args, { stdio: "inherit", ...options });
	if (result.status !== 0) process.exit(result.status ?? 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const options = parseArgs(process.argv.slice(2));
	if (options.error) {
		console.error(`build-dev-app: ${options.error}`);
		process.exit(2);
	}
	const env = devBuildEnv(options.server);
	run("pnpm", ["exec", "vite", "build"], { cwd: APP_DIR, env });
	run("pnpm", ["exec", "cap", "sync", "android"], { cwd: APP_DIR, env });
	run("./gradlew", ["assembleDebug", "-PleseflussDev"], { cwd: join(APP_DIR, "android"), env });
	if (options.isInstall) run("adb", ["install", "-r", APK], { env });
	else console.log(`Dev build ready: ${APK}\nInstall with: adb install -r ${APK}`);
}
