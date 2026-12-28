// Measures one piano piece played as scheduled segments (LESE-435.1):
//   node scripts/piano-spike.mjs build                    pinned source -> tmp/piano-spike/ (ignored)
//   node scripts/piano-spike.mjs render|play <target>     against a dev server on PIANO_SPIKE_URL
// <target> is chromium, webkit, or the DevTools WebSocket URL of an Android WebView page that
// already shows the dev server. E2E_WEBKIT_WS names a Playwright server for a host that cannot
// launch WebKit itself (scripts/e2e-app-webkit.sh starts one). `play` takes options as JSON (PlayOptions in src/test-hooks/piece.ts).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, webkit } from "@playwright/test";
import { bytes, decode, encodeMp3, RATE, RAW, run } from "./build-ambience-loops.mjs";
import { buildPiece } from "./piano-segments.mjs";

const DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tmp/piano-spike");
const URL_BASE = process.env.PIANO_SPIKE_URL ?? "http://localhost:3467";

/** Bach, Prelude in C BWV 846, Kimiko Ishizaka, CC0: archive.org/details/bach-well-tempered-clavier-book-1 */
const SOURCE = {
	download:
		"https://archive.org/download/bach-well-tempered-clavier-book-1/Kimiko%20Ishizaka%20-%20Bach-%20Well-Tempered%20Clavier%2C%20Book%201%20-%2001%20Prelude%20No.%201%20in%20C%20major%2C%20BWV%20846.flac",
	sha256: "72322c98973c0d29585600b58c2a39e187050c4068007b7f345f61f90040746a",
};

async function source() {
	const file = path.join(DIR, "source/bwv846.flac");
	if (!fs.existsSync(file)) {
		const response = await fetch(SOURCE.download, { headers: { "User-Agent": "audio-prep/1.0" } });
		if (!response.ok) throw new Error(`${response.status} ${SOURCE.download}`);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()));
	}
	const got = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
	if (got !== SOURCE.sha256) throw new Error(`${file} is not the pinned source (sha256 ${got})`);
	return file;
}

async function build() {
	const samples = decode(await source());
	const { data, ...piece } = buildPiece(samples);
	fs.writeFileSync(path.join(DIR, "piece.mp3"), data);
	encodeMp3(samples, path.join(DIR, "unsegmented.mp3"));
	fs.writeFileSync(path.join(DIR, "piece.json"), JSON.stringify(piece));
	run(
		"ffmpeg",
		["-v", "error", "-y", ...RAW, "-i", "-", "-c:a", "pcm_f32le", path.join(DIR, "reference.wav")],
		bytes(samples),
	);
	console.log(
		`${samples.length / RATE} s, ${piece.segments.length} segments, ${data.length} bytes`,
	);
}

async function inBrowser(name, expression) {
	const type = name === "webkit" ? webkit : chromium;
	const args =
		name === "webkit"
			? []
			: ["--js-flags=--expose-gc", "--autoplay-policy=no-user-gesture-required"];
	const server = name === "webkit" ? process.env.E2E_WEBKIT_WS : undefined;
	const browser = server ? await type.connect(server) : await type.launch({ args });
	try {
		const page = await browser.newPage();
		await page.route("**/piano-spike-page", (route) =>
			route.fulfill({ contentType: "text/html", body: "<button>start</button>" }),
		);
		await page.goto(`${URL_BASE}/piano-spike-page`);
		await page.click("button");
		return { browser: `${name} ${browser.version()}`, ...(await page.evaluate(expression)) };
	} finally {
		await browser.close();
	}
}

async function inWebView(url, expression) {
	const socket = new WebSocket(url);
	await new Promise((resolve, reject) => {
		socket.onopen = resolve;
		socket.onerror = () => reject(new Error(`no DevTools at ${url}`));
	});
	const waiting = new Map();
	let lastId = 0;
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			waiting.set(++lastId, { resolve, reject });
			socket.send(JSON.stringify({ id: lastId, method, params }));
		});
	const evaluate = async (code) => {
		const { result, exceptionDetails } = await send("Runtime.evaluate", {
			expression: code,
			awaitPromise: true,
			returnByValue: true,
			userGesture: true,
		});
		if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
		return result.value;
	};
	socket.onmessage = ({ data }) => {
		const { id, result, error } = JSON.parse(data);
		if (error) waiting.get(id)?.reject(new Error(error.message));
		else waiting.get(id)?.resolve(result);
		waiting.delete(id);
	};
	socket.onclose = () => {
		for (const { reject } of waiting.values())
			reject(new Error("the WebView closed the connection"));
	};
	let isRunning = true;
	const answer = evaluate(expression).finally(() => {
		isRunning = false;
	});
	answer.catch(() => {});
	const alive = [];
	while (isRunning) {
		await Promise.race([answer.catch(() => {}), new Promise((done) => setTimeout(done, 2000))]);
		if (!isRunning) break;
		await send("HeapProfiler.collectGarbage");
		alive.push((await evaluate("window.__lesefluss_e2e_piece?.status()"))?.alive ?? 0);
	}
	const value = await answer;
	socket.close();
	return { ...value, maxAliveBuffers: Math.max(...alive), aliveSamples: alive.length };
}

const [command, target, options = "{}"] = process.argv.slice(2);
if (command === "build") {
	await build();
} else if ((command === "render" || command === "play") && target) {
	const measure = target.startsWith("ws") ? inWebView : inBrowser;
	const calls =
		command === "play"
			? [`play(dir, ${JSON.stringify(JSON.parse(options))})`]
			: ["render(dir, 44100)", "render(dir, 48000)"];
	for (const call of calls) {
		const result = await measure(
			target,
			`(async () => {
				await import("/test-hooks/piece.ts");
				const dir = ${JSON.stringify(`/@fs${DIR}/`)};
				return window.__lesefluss_e2e_piece.${call};
			})()`,
		);
		console.log(JSON.stringify(result));
	}
} else {
	console.error("usage: piano-spike.mjs build | render <target> | play <target> [options]");
	process.exitCode = 2;
}
