// Scrolls the open screen of a debuggable app build made with VITE_PERF_HOOKS=1
// while nothing hashes (A) and while the fingerprint hook hashes the server's
// files (B), A/B/A per round, and records bridge traffic, long frames and rAF
// gaps. Start server.mjs first; open a long collection on the device.
// node scripts/perf-fingerprint/measure.mjs --device emulator-5554 --label before
//   [--path native|js] [--port 5541] [--cdp-port 5542] [--throttle 1] [--rounds 3]
//   [--phase-ms 12000] [--files 4]
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deviceArg, flag } from "./device.mjs";

const device = deviceArg();
const label = flag("label") ?? "run";
const port = Number(flag("port") ?? 5541);
const cdpPort = Number(flag("cdp-port") ?? 5542);
const throttle = Number(flag("throttle") ?? 1);
const rounds = Number(flag("rounds") ?? 3);
const phaseMs = Number(flag("phase-ms") ?? 12000);
const fileCount = Number(flag("files") ?? 4);
// "js" measures the ranged read through the bridge, as before LESE-425, on the same build.
const hashPath = flag("path") ?? "native";
if (hashPath !== "native" && hashPath !== "js") throw new Error("--path is native or js");
const pkg = "app.lesefluss";
const outDir = join(dirname(fileURLToPath(import.meta.url)), "../../.perf/fingerprint");

const adb = (...args) => execFileSync("adb", ["-s", device, ...args]).toString();
const server = async (path) => (await fetch(`http://localhost:${port}/${path}`)).json();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect() {
	const pid = adb("shell", "pidof", pkg).trim().split(/\s+/)[0];
	if (!pid) throw new Error(`${pkg} is not running on ${device}`);
	adb("reverse", `tcp:${port}`, `tcp:${port}`);
	execFileSync("adb", [
		"-s",
		device,
		"forward",
		`tcp:${cdpPort}`,
		`localabstract:webview_devtools_remote_${pid}`,
	]);
	const targets = await (await fetch(`http://localhost:${cdpPort}/json/list`)).json();
	const target = targets.find((t) => t.type === "page" && /localhost/.test(t.url));
	if (!target) throw new Error("No app page among the WebView's targets");
	const socket = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => {
		socket.onopen = resolve;
		socket.onerror = reject;
	});
	let next = 0;
	const waiting = new Map();
	socket.onmessage = (event) => {
		const message = JSON.parse(event.data);
		const call = waiting.get(message.id);
		if (!call) return;
		waiting.delete(message.id);
		if (message.error) call.reject(new Error(message.error.message));
		else call.resolve(message.result);
	};
	const send = (method, params = {}) =>
		new Promise((resolve, reject) => {
			const id = ++next;
			waiting.set(id, { resolve, reject });
			socket.send(JSON.stringify({ id, method, params }));
		});
	const evaluate = async (expression) => {
		const { result, exceptionDetails } = await send("Runtime.evaluate", {
			expression,
			awaitPromise: true,
			returnByValue: true,
		});
		if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? "evaluate");
		return result.value;
	};
	return { send, evaluate, close: () => socket.close() };
}

/** Bridge, LoAF, long task and rAF recorders, kept on window between phases. */
const RECORDER_VERSION = 2;
const RECORDERS = `(() => {
	const RECORDER_VERSION = ${RECORDER_VERSION};
	if (window.__perf?.version === RECORDER_VERSION) return true;
	const perf = (window.__perf = { version: RECORDER_VERSION, on: false, bridgeIn: [], bridgeOut: [], loaf: [], longtask: [], frames: [] });
	const bridge = window.androidBridge;
	if (!bridge) throw new Error("no androidBridge");
	// A later version of these recorders wraps the bridge's own handlers, not an older wrapper.
	const own = (window.__perfOwn ??= { onmessage: bridge.onmessage, postMessage: bridge.postMessage });
	const onmessage = own.onmessage;
	bridge.onmessage = function (event) {
		const start = performance.now();
		const size = typeof event.data === "string" ? event.data.length : 0;
		onmessage.call(this, event);
		const sync = performance.now() - start;
		const channel = new MessageChannel();
		channel.port1.onmessage = () => {
			if (perf.on) perf.bridgeIn.push({ start, size, sync, task: performance.now() - start });
		};
		channel.port2.postMessage(0);
	};
	const postMessage = own.postMessage.bind(bridge);
	bridge.postMessage = (data) => {
		if (perf.on) {
			let method = "?";
			try { const call = JSON.parse(data); method = call.pluginId + "." + call.methodName; } catch {}
			perf.bridgeOut.push({ method, size: data.length });
		}
		return postMessage(data);
	};
	for (const type of ["long-animation-frame", "longtask"]) {
		try {
			new PerformanceObserver((list) => {
				if (!perf.on) return;
				for (const e of list.getEntries())
					(type === "longtask" ? perf.longtask : perf.loaf).push({
						start: e.startTime,
						duration: e.duration,
						blocking: e.blockingDuration ?? 0,
						scripts: (e.scripts ?? []).map((s) => ({ invoker: s.invoker, duration: s.duration, source: s.sourceURL?.slice(-60) })),
					});
			}).observe({ type, buffered: false });
		} catch {}
	}
	let last = 0;
	const frame = (now) => {
		if (perf.on && last) perf.frames.push(now - last);
		last = now;
		requestAnimationFrame(frame);
	};
	requestAnimationFrame(frame);
	return true;
})()`;

const LOOP =
	"(() => { const t = performance.now(); let x = 0; for (let i = 0; i < 2e7; i++) x = (x + i * 7) % 1000003; return performance.now() - t; })()";

function quantile(values, q) {
	if (!values.length) return 0;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function summarize(raw, ms) {
	const per10s = (n) => +((n * 10000) / ms).toFixed(1);
	const gaps = raw.frames;
	const bridgeMethods = {};
	for (const call of raw.bridgeOut)
		bridgeMethods[call.method] = (bridgeMethods[call.method] ?? 0) + 1;
	// WebView names no script for the bridge's message task, so a long frame is
	// the bridge's when it overlaps the handling of a big bridge message (decode
	// and hashing run in later tasks than the message itself).
	const bridgeLong = raw.loaf.filter(
		(f) =>
			f.duration > 50 &&
			raw.bridgeIn.some(
				(m) => m.size > 64 * 1024 && m.start < f.start + f.duration && m.start + m.task > f.start,
			),
	);
	return {
		ms,
		frames: gaps.length,
		frameMedian: +quantile(gaps, 0.5).toFixed(1),
		frameP95: +quantile(gaps, 0.95).toFixed(1),
		frameMax: +Math.max(0, ...gaps).toFixed(0),
		gapsOver50Per10s: per10s(gaps.filter((g) => g > 50).length),
		gapsOver100Per10s: per10s(gaps.filter((g) => g > 100).length),
		stallMsPer10s: per10s(gaps.filter((g) => g > 50).reduce((sum, g) => sum + g, 0)),
		bridgeInCount: raw.bridgeIn.length,
		bridgeInMaxKB: +(Math.max(0, ...raw.bridgeIn.map((m) => m.size)) / 1024).toFixed(0),
		bridgeInTotalMB: +(raw.bridgeIn.reduce((sum, m) => sum + m.size, 0) / 2 ** 20).toFixed(1),
		bridgeTaskMax: +Math.max(0, ...raw.bridgeIn.map((m) => m.task)).toFixed(0),
		bridgeTaskP95Big: +quantile(
			raw.bridgeIn.filter((m) => m.size > 64 * 1024).map((m) => m.task),
			0.95,
		).toFixed(0),
		bridgeMethods,
		loafOver50: raw.loaf.filter((f) => f.duration > 50).length,
		loafBridgeOver50: bridgeLong.length,
		longtasks: raw.longtask.length,
		longtaskMax: +Math.max(0, ...raw.longtask.map((t) => t.duration)).toFixed(0),
	};
}

async function scrollFor(cdp, ms, until) {
	const { w, h } = await cdp.evaluate("({ w: innerWidth, h: innerHeight })");
	const end = Date.now() + ms;
	let down = true;
	while (Date.now() < end && !(until && (await until()))) {
		await cdp.send("Input.synthesizeScrollGesture", {
			x: Math.round(w / 2),
			y: Math.round(h / 2),
			yDistance: down ? -Math.round(h * 0.6) : Math.round(h * 0.6),
			speed: 800,
			gestureSourceType: "touch",
		});
		down = !down;
		await sleep(400);
	}
}

async function phase(cdp, kind, info) {
	await cdp.evaluate(
		"(() => { const p = window.__perf; p.bridgeIn = []; p.bridgeOut = []; p.loaf = []; p.longtask = []; p.frames = []; p.on = true; return true; })()",
	);
	const started = Date.now();
	let hash = null;
	if (kind === "B") {
		await server("reset");
		await cdp.evaluate(`(() => {
			window.__perfHash = { done: false };
			window.__lesefluss_perf_fingerprint({ catalogUrl: "http://localhost:${port}/", paths: ${JSON.stringify(info.names.slice(0, fileCount))}, atOnce: 2, nativeHash: ${hashPath === "native"} })
				.then((r) => { window.__perfHash = { done: true, ...r }; })
				.catch((e) => { window.__perfHash = { done: true, error: String(e && e.message || e) }; });
			return true;
		})()`);
		await scrollFor(cdp, phaseMs, () => cdp.evaluate("window.__perfHash.done"));
	} else {
		await scrollFor(cdp, phaseMs);
	}
	const ms = Date.now() - started;
	const raw = await cdp.evaluate("(() => { window.__perf.on = false; return window.__perf; })()");
	const summary = summarize(raw, ms);
	if (kind === "B") {
		while (!(await cdp.evaluate("window.__perfHash.done"))) await sleep(500);
		hash = await cdp.evaluate("window.__perfHash");
		const stats = await server("stats");
		const expected = info.size * fileCount;
		const digestsOk =
			!hash.error && Object.values(hash.digests ?? {}).every((d) => d === info.sha256);
		summary.hash = {
			error: hash.error ?? null,
			files: Object.keys(hash.digests ?? {}).length,
			digestsOk,
			servedMB: +(stats.bytes / 2 ** 20).toFixed(0),
			expectedMB: +(expected / 2 ** 20).toFixed(0),
			hashMs: hash.ms,
			mbPerS: hash.ms ? +(stats.bytes / 2 ** 20 / (hash.ms / 1000)).toFixed(1) : 0,
			path: hashPath,
			valid:
				digestsOk &&
				stats.bytes >= expected &&
				ms >= 5000 &&
				(hashPath === "native") === (summary.bridgeMethods["ConnectorHttp.hashFile"] ?? 0) > 0,
		};
		await sleep(2000);
	}
	return summary;
}

const info = await server("sha256");
const cdp = await connect();
const loopBefore = await cdp.evaluate(LOOP);
if (throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: throttle });
const loopAfter = await cdp.evaluate(LOOP);
await cdp.evaluate(RECORDERS);
if (!(await cdp.evaluate("typeof window.__lesefluss_perf_fingerprint === 'function'")))
	throw new Error("No perf hook: build the app with VITE_PERF_HOOKS=1");

const result = {
	label,
	device,
	throttle,
	loopMs: { before: +loopBefore.toFixed(0), after: +loopAfter.toFixed(0) },
	file: { mb: +(info.size / 2 ** 20).toFixed(0), files: fileCount },
	rounds: [],
};
console.log(`loop ${result.loopMs.before} ms → ${result.loopMs.after} ms at throttle ${throttle}`);
await phase(cdp, "A", info);
for (let round = 0; round < rounds; round++) {
	const entry = { A1: await phase(cdp, "A", info), B: await phase(cdp, "B", info) };
	entry.A2 = await phase(cdp, "A", info);
	result.rounds.push(entry);
	const line = (name, s) =>
		`${name} median ${s.frameMedian} p95 ${s.frameP95} max ${s.frameMax} >50/10s ${s.gapsOver50Per10s} stall/10s ${s.stallMsPer10s} bridgeMaxKB ${s.bridgeInMaxKB} bridgeTaskMax ${s.bridgeTaskMax} loafBridge>50 ${s.loafBridgeOver50}`;
	console.log(`round ${round + 1}`);
	console.log(`  ${line("A1", entry.A1)}`);
	console.log(`  ${line("B ", entry.B)}`);
	console.log(
		`     hash ${JSON.stringify(entry.B.hash)} methods ${JSON.stringify(entry.B.bridgeMethods)}`,
	);
	console.log(`  ${line("A2", entry.A2)}`);
}
if (throttle > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
cdp.close();
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `result-${label}-${Date.now()}.json`);
writeFileSync(out, JSON.stringify(result, null, 2));
console.log(out);
