// The built server once lacked sharp's native packages and answered 500 on
// every route (LESE-265). It runs from a copy outside the workspace, because
// inside it a package the build failed to trace into .output still resolves.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WEB = resolve(fileURLToPath(import.meta.url), "../..");
const requireWeb = createRequire(join(WEB, "package.json"));
const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEElEQVQImWM4oaEBRwzEcQDRQxGBpDPMeQAAAABJRU5ErkJggg==",
	"base64",
);
const READY_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;

const args = process.argv.slice(2);
const urlArg = args.includes("--url") ? args[args.indexOf("--url") + 1] : undefined;
const known = new Set(["--build", "--url", urlArg]);
if ((args.includes("--url") && !urlArg?.startsWith("http")) || args.some((a) => !known.has(a))) {
	console.error("usage: smoke-output.mjs [--build] [--url <base URL of a running server>]");
	process.exit(2);
}
const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
	console.error("smoke: DATABASE_URL must name a throwaway, migrated database");
	process.exit(2);
}
// The check seeds a user with a valid session.
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(DATABASE_URL).hostname)) {
	console.error("smoke: DATABASE_URL must point at a local throwaway database");
	process.exit(2);
}

function request(url, init) {
	return fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}

function freePort() {
	return new Promise((done, failed) => {
		const server = createServer().listen(0, "127.0.0.1", () => {
			const { port } = server.address();
			server.close(() => done(port));
		});
		server.on("error", failed);
	});
}

async function seedSession() {
	const { Client } = requireWeb("pg");
	const client = new Client({ connectionString: DATABASE_URL });
	await client.connect();
	const userId = `smoke-${randomUUID()}`;
	const token = randomUUID().replaceAll("-", "");
	try {
		await client.query(
			`INSERT INTO "user" (id, name, email, email_verified, created_at, updated_at)
			 VALUES ($1, 'Smoke', $2, true, now(), now())`,
			[userId, `${userId}@smoke.invalid`],
		);
		await client.query(
			`INSERT INTO session (id, token, user_id, expires_at, created_at, updated_at)
			 VALUES ($1, $2, $3, now() + interval '1 hour', now(), now())`,
			[`${userId}-session`, token, userId],
		);
	} finally {
		await client.end();
	}
	return token;
}

async function waitUntilUp(base, server) {
	const deadline = Date.now() + READY_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (server && (server.exitCode !== null || server.signalCode !== null)) {
			throw new Error(`server exited (${server.exitCode ?? server.signalCode})`);
		}
		try {
			await request(`${base}/api/latest-version`);
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 250));
		}
	}
	throw new Error(`server did not answer within ${READY_TIMEOUT_MS / 1000} s`);
}

async function check(name, run) {
	try {
		await run();
		console.log(`ok    ${name}`);
		return true;
	} catch (error) {
		console.log(`FAIL  ${name}: ${error.message}`);
		return false;
	}
}

function expectStatus(response, status) {
	if (response.status !== status) throw new Error(`status ${response.status}, expected ${status}`);
}

async function runChecks(base) {
	const token = await seedSession();
	const results = [
		await check("GET / renders the home page", async () => {
			const response = await request(`${base}/`);
			expectStatus(response, 200);
			if (!(await response.text()).includes("<html")) throw new Error("no HTML in the body");
		}),
		await check("GET /api/latest-version answers JSON", async () => {
			const response = await request(`${base}/api/latest-version`);
			expectStatus(response, 200);
			await response.json();
		}),
		await check("an uploaded avatar is resized and served as WebP", async () => {
			const upload = await request(`${base}/api/social/avatar`, {
				method: "POST",
				headers: { authorization: `Bearer ${token}`, "content-type": "image/png" },
				body: PNG,
			});
			expectStatus(upload, 200);
			const { avatarUrl } = await upload.json();
			if (!avatarUrl) throw new Error("the upload answered no avatarUrl");
			const image = await request(`${base}${new URL(avatarUrl).pathname}`);
			expectStatus(image, 200);
			const { format, width, height } = await requireWeb("sharp")(
				Buffer.from(await image.arrayBuffer()),
			).metadata();
			if (format !== "webp" || width !== 256 || height !== 256) {
				throw new Error(`answered ${format} ${width}x${height}, expected webp 256x256`);
			}
		}),
	];
	return results.every(Boolean);
}

async function runOutput() {
	if (args.includes("--build")) {
		// Same blanking as e2e:app's build, so apps/web/.env values stay out of .output.
		execFileSync("pnpm", ["build"], {
			cwd: WEB,
			stdio: "inherit",
			env: { ...process.env, UMAMI_URL: "", VITE_SENTRY_DSN: "", SENTRY_DSN: "" },
		});
	}
	const output = join(WEB, ".output");
	if (!existsSync(join(output, "server/index.mjs"))) {
		throw new Error("no apps/web/.output: build first or pass --build");
	}
	const dir = mkdtempSync(join(tmpdir(), "lesefluss-smoke-"));
	let server;
	try {
		cpSync(output, join(dir, ".output"), { recursive: true, verbatimSymlinks: true });
		const port = await freePort();
		const base = `http://127.0.0.1:${port}`;
		server = spawn("node", [".output/server/index.mjs"], {
			cwd: dir,
			stdio: ["ignore", "inherit", "inherit"],
			env: {
				PATH: process.env.PATH,
				NODE_ENV: "production",
				PORT: String(port),
				HOST: "127.0.0.1",
				DATABASE_URL,
				BETTER_AUTH_URL: base,
				BETTER_AUTH_SECRET: "smoke-secret-not-for-production-use-0000000",
				GOOGLE_CLIENT_ID: "smoke",
				GOOGLE_CLIENT_SECRET: "smoke",
				DISCORD_CLIENT_ID: "smoke",
				DISCORD_CLIENT_SECRET: "smoke",
				RESEND_API_KEY: "smoke-no-mail",
				// Production sets a DSN, and Sentry.init loads its instrumentation then;
				// nothing listens on port 9.
				SENTRY_DSN: "http://smoke@127.0.0.1:9/0",
			},
		});
		await waitUntilUp(base, server);
		return await runChecks(base);
	} finally {
		server?.kill("SIGKILL");
		rmSync(dir, { recursive: true, force: true });
	}
}

async function runAgainst(base) {
	await waitUntilUp(base);
	return runChecks(base);
}

const ok = urlArg ? await runAgainst(urlArg) : await runOutput();
console.log(ok ? "smoke: built server green" : "smoke: built server red");
process.exit(ok ? 0 : 1);
