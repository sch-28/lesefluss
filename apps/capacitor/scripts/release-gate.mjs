// The pre-release gate (LESE-134.2): `pnpm gate:release` in apps/capacitor.
// Runs each part strictly one after another, each under its own timeout, and
// kills every process a part started (dev servers, test workers, browsers)
// before the next part begins, also on a timeout or when the gate is stopped.
// Exits 1 when any part is red. Linux only: processes are tracked via /proc.
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { FRAMED_SPECS, NEW_READER_SPECS, RENDERER_SPECS } from "./gate-specs.mjs";

const APP_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_DIR = join(APP_DIR, "../..");
const MIN = 60_000;

export { FRAMED_SPECS, NEW_READER_SPECS, RENDERER_SPECS };

export function releaseParts(reportDir) {
	const rendererReport = join(reportDir, "renderer.json");
	const parts = [
		{
			name: "controller case matrix",
			command: "pnpm",
			args: ["exec", "vitest", "run", "src/reader/position", "--allowOnly=false"],
			timeoutMs: 10 * MIN,
		},
		{ name: "position harness", command: "pnpm", args: ["e2e:position"], timeoutMs: 45 * MIN },
		{
			name: "renderer performance",
			command: "pnpm",
			args: [
				"exec",
				"sh",
				"scripts/e2e-isolated.sh",
				"playwright",
				"test",
				...RENDERER_SPECS,
				"--workers",
				"1",
				"--reporter",
				"list,json",
			],
			env: { PLAYWRIGHT_JSON_OUTPUT_FILE: rendererReport, E2E_RENDERER_PERF: "1" },
			specs: RENDERER_SPECS,
			metricsReport: rendererReport,
			timeoutMs: 30 * MIN,
		},
		{
			name: "format fidelity (unit)",
			command: "pnpm",
			args: ["exec", "vitest", "run", "src/__tests__/fidelity.test.ts", "--allowOnly=false"],
			cwd: join(REPO_DIR, "packages/book-import"),
			timeoutMs: 10 * MIN,
		},
		{
			name: "format fidelity (Chromium)",
			command: "pnpm",
			args: [
				"exec",
				"sh",
				"scripts/e2e-isolated.sh",
				"playwright",
				"test",
				"e2e/format-fidelity.spec.ts",
				"--workers",
				"1",
			],
			specs: ["e2e/format-fidelity.spec.ts"],
			timeoutMs: 15 * MIN,
		},
		{
			name: "framed specs",
			command: "pnpm",
			args: [
				"exec",
				"sh",
				"scripts/e2e-isolated.sh",
				"playwright",
				"test",
				...FRAMED_SPECS,
				"--workers",
				"1",
				"--retries",
				"1",
			],
			env: { E2E_FRAMED: "1" },
			specs: FRAMED_SPECS,
			timeoutMs: 60 * MIN,
		},
		{ name: "e2e", command: "pnpm", args: ["e2e"], specs: NEW_READER_SPECS, timeoutMs: 90 * MIN },
		{ name: "e2e:app", command: "pnpm", args: ["e2e:app"], timeoutMs: 60 * MIN },
		// e2e:app serves .output from inside the workspace, where a package the
		// build failed to copy into .output still resolves (LESE-265).
		{
			name: "built server",
			command: "bash",
			args: ["scripts/integration-pg.sh", "pnpm", "--dir", "apps/web", "smoke:output", "--build"],
			cwd: REPO_DIR,
			timeoutMs: 15 * MIN,
		},
	];
	return parts.map((part) => ({ ...part, env: { E2E_FORBID_ONLY: "1", ...part.env } }));
}

/** The files, relative to the test dir, in which a Playwright `--list` JSON report holds a test. */
export function filesWithTests(listReport) {
	const listed = new Set();
	const walk = (suite) => {
		if (suite.specs?.some((spec) => spec.tests?.length)) listed.add(suite.file);
		for (const child of suite.suites ?? []) walk(child);
	};
	for (const suite of listReport.suites ?? []) walk(suite);
	return listed;
}

/** The files of `specs` in which a Playwright `--list` JSON report holds no test. */
export function specsWithoutTests(listReport, specs) {
	const listed = [...filesWithTests(listReport)];
	return specs.filter((spec) => !listed.some((file) => spec.endsWith(`/${file}`)));
}

/**
 * The part's tests as a Playwright `--list` JSON report, listed with its own env;
 * null when Playwright gives none. The report goes to stdout, not to the part's
 * PLAYWRIGHT_JSON_OUTPUT_FILE.
 */
export async function listTests(part, specs = part.specs ?? []) {
	const env = { ...process.env, ...part.env };
	delete env.PLAYWRIGHT_JSON_OUTPUT_FILE;
	const child = spawn(
		"pnpm",
		["exec", "playwright", "test", "--list", "--reporter", "json", ...specs],
		{
			cwd: part.cwd ?? APP_DIR,
			env,
			stdio: ["ignore", "pipe", "ignore"],
		},
	);
	let out = "";
	child.stdout.setEncoding("utf8").on("data", (chunk) => {
		out += chunk;
	});
	const code = await new Promise((resolve) => {
		child.on("error", () => resolve(null));
		child.on("exit", resolve);
	});
	try {
		return { code, report: JSON.parse(out) };
	} catch {
		return { code, report: null };
	}
}

/**
 * Playwright passes a run as long as one test matched, so a tag filter that
 * drops a whole spec goes unseen (LESE-251). One line per spec of the part
 * that selects nothing, empty when each does.
 */
export async function specMisses(part) {
	const { code, report } = await listTests(part);
	if (!report) return [`could not list the part's tests (playwright --list exit ${code})`];
	const listErrors = (report.errors ?? []).map((e) => `playwright --list: ${e.message ?? e}`);
	const empty = specsWithoutTests(report, part.specs).map((spec) => `${spec}: selects no test`);
	return [...listErrors, ...empty];
}

export function readThresholds() {
	return JSON.parse(readFileSync(join(APP_DIR, "e2e/release-gate/thresholds.json"), "utf8"));
}

/** pid → { ppid, start } for every process; `start` tells a reused pid apart. */
function processTable() {
	const table = new Map();
	for (const entry of readdirSync("/proc")) {
		if (!/^\d+$/.test(entry)) continue;
		let stat;
		try {
			stat = readFileSync(`/proc/${entry}/stat`, "utf8");
		} catch {
			continue;
		}
		// The command name may hold spaces and parentheses; the fields start after its last ")".
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		if (fields[0] === "Z") continue;
		table.set(Number(entry), { ppid: Number(fields[1]), start: fields[19] });
	}
	return table;
}

/**
 * Every process that descends from `rootPid`, kept by polling: a dev server
 * Playwright starts detached, or a worker whose parent dies first, is
 * reparented away from the tree, so it is only found while its parent lives.
 */
export function trackTree(rootPid, pollMs = 500) {
	const seen = new Map();
	const scan = () => {
		const table = processTable();
		const root = table.get(rootPid);
		if (root && !seen.has(rootPid)) seen.set(rootPid, root.start);
		const children = new Map();
		for (const [pid, { ppid }] of table) {
			if (!children.has(ppid)) children.set(ppid, []);
			children.get(ppid).push(pid);
		}
		const queue = [...seen.keys()].filter((pid) => table.get(pid)?.start === seen.get(pid));
		while (queue.length) {
			for (const child of children.get(queue.pop()) ?? []) {
				if (seen.has(child)) continue;
				seen.set(child, table.get(child).start);
				queue.push(child);
			}
		}
		return table;
	};
	scan();
	const timer = setInterval(scan, pollMs);
	const alive = () => {
		const table = scan();
		return [...seen].filter(([pid, start]) => table.get(pid)?.start === start).map(([p]) => p);
	};
	const signal = (pids, sig) => {
		for (const pid of pids) {
			try {
				process.kill(pid, sig);
			} catch {}
		}
	};
	return {
		alive,
		stop: () => clearInterval(timer),
		/** SIGTERM to every live tracked process, SIGKILL to what is left after `graceMs`; resolves with how many were alive. */
		async kill(graceMs) {
			const live = alive();
			signal(live, "SIGTERM");
			const deadline = Date.now() + graceMs;
			while (alive().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
			signal(alive(), "SIGKILL");
			return live.length;
		},
		killNow: () => signal(alive(), "SIGKILL"),
	};
}

/** The measured renderer metrics in a Playwright JSON report, from `measured()` annotations. */
export function collectMetrics(report) {
	const out = [];
	const walk = (suite) => {
		for (const child of suite.suites ?? []) walk(child);
		for (const spec of suite.specs ?? []) {
			for (const test of spec.tests ?? []) {
				const annotations = test.results?.at(-1)?.annotations ?? test.annotations ?? [];
				for (const a of annotations) {
					if (a.type !== "metric") continue;
					out.push({ ...JSON.parse(a.description), test: `${spec.file} › ${spec.title}` });
				}
			}
		}
	};
	for (const suite of report.suites ?? []) walk(suite);
	return out;
}

const fmt = (value) =>
	Number.isFinite(value) ? String(Math.round(value * 10) / 10) : String(value);

/** One line per metric that misses its threshold or was never measured; empty when all pass. */
export function judgeMetrics(measurements, thresholds) {
	const misses = [];
	for (const m of measurements) {
		if (!thresholds.metrics[m.metric]) misses.push(`${m.metric}: no threshold in thresholds.json`);
	}
	for (const [name, limits] of Object.entries(thresholds.metrics)) {
		for (const bound of ["atLeast", "atMost"]) {
			for (const [rate, limit] of Object.entries(limits[bound] ?? {})) {
				const at = `${limits.label} at ${rate}x CPU`;
				const taken = measurements.filter((m) => m.metric === name && String(m.throttle) === rate);
				if (!taken.length) misses.push(`${at}: not measured`);
				for (const { value, test } of taken) {
					// A NaN reached JSON as null, and null <= limit holds.
					const ok =
						Number.isFinite(value) && (bound === "atLeast" ? value >= limit : value <= limit);
					if (!ok) {
						const op = bound === "atLeast" ? ">=" : "<=";
						misses.push(`${at}: measured ${fmt(value)}, threshold ${op} ${limit} (${test})`);
					}
				}
			}
		}
	}
	return misses;
}

function metricMisses(path, thresholds) {
	let report;
	try {
		report = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		return [`no metrics report at ${path}: ${error.message}`];
	}
	return judgeMetrics(collectMetrics(report), thresholds);
}

/**
 * Counts the tests Playwright passed only on a retry, from the "N flaky" lines
 * of its summary; a part that runs Playwright more than once adds them up.
 */
export function flakyCounter() {
	let rest = "";
	let flaky = 0;
	const scan = (line) => {
		const match = /^\s*(\d+) flaky\s*$/.exec(stripVTControlCharacters(line));
		if (match) flaky += Number(match[1]);
	};
	return {
		write(chunk) {
			const lines = (rest + chunk).split(/\r?\n/);
			rest = lines.pop() ?? "";
			lines.forEach(scan);
		},
		total() {
			scan(rest);
			rest = "";
			return flaky;
		},
	};
}

let running = null;

export async function runPart(part, { stdio = "inherit", graceMs = 20_000, pollMs, thresholds }) {
	const started = Date.now();
	const unselected = part.specs ? await specMisses(part) : [];
	if (unselected.length) {
		return {
			name: part.name,
			ok: false,
			timedOut: false,
			code: null,
			error: "it selects no test in some of its specs",
			leftovers: 0,
			misses: unselected,
			retried: 0,
			seconds: Math.round((Date.now() - started) / 1000),
		};
	}
	const child = spawn(part.command, part.args, {
		cwd: part.cwd ?? APP_DIR,
		env: { ...process.env, ...part.env },
		stdio: [stdio, "pipe", stdio],
		// Its own process group, so a Ctrl-C reaches the part only through the gate's kill.
		detached: true,
	});
	const flaky = flakyCounter();
	child.stdout?.setEncoding("utf8");
	child.stdout?.on("data", (chunk) => {
		flaky.write(chunk);
		if (stdio === "inherit") process.stdout.write(chunk);
	});
	const tracker = child.pid ? trackTree(child.pid, pollMs) : null;
	running = tracker;
	let timedOut = false;
	const exit = await new Promise((resolve) => {
		const timer = setTimeout(() => {
			timedOut = true;
			tracker?.kill(graceMs);
		}, part.timeoutMs);
		child.on("error", (error) => {
			clearTimeout(timer);
			resolve({ code: null, error: error.message });
		});
		child.on("exit", (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal });
		});
	});
	const leftovers = tracker ? await tracker.kill(graceMs) : 0;
	tracker?.stop();
	// "exit" can come before the last output; the summary with its flaky count is at the end.
	if (child.stdout)
		await Promise.race([
			finished(child.stdout).catch(() => {}),
			new Promise((r) => setTimeout(r, 2000).unref()),
		]);
	running = null;
	const misses =
		part.metricsReport && !timedOut ? metricMisses(part.metricsReport, thresholds) : [];
	return {
		name: part.name,
		pid: child.pid,
		ok: !timedOut && exit.code === 0 && misses.length === 0,
		timedOut,
		...exit,
		leftovers,
		misses,
		retried: flaky.total(),
		seconds: Math.round((Date.now() - started) / 1000),
	};
}

function verdict(r, timeoutMs) {
	if (r.timedOut) return `TIME  ${r.name}: timed out after ${Math.round(timeoutMs / MIN)} min`;
	if (r.error) return `FAIL  ${r.name}: did not start (${r.error})`;
	const how = r.code === 0 ? "" : r.signal ? `, killed by ${r.signal}` : `, exit ${r.code}`;
	const retried = r.retried ? `, ${r.retried} retried (flaky)` : "";
	return `${r.ok ? "PASS" : "FAIL"}  ${r.name} (${r.seconds} s${how}${retried})`;
}

/** Runs the parts in order and returns 0 when every one is green, else 1. */
export async function runGate(
	parts,
	{ log = console.log, thresholds = readThresholds(), ...options } = {},
) {
	const results = [];
	for (const [i, part] of parts.entries()) {
		if (stopping) break;
		log(
			`\n== release gate [${i + 1}/${parts.length}] ${part.name}: ${part.command} ${part.args.join(" ")}`,
		);
		const result = await runPart(part, { ...options, thresholds });
		results.push(result);
		log(verdict(result, part.timeoutMs));
		if (result.leftovers)
			log(`      stopped ${result.leftovers} process(es) the part left running`);
	}
	log("\nRelease gate");
	for (const [i, r] of results.entries()) {
		log(`  ${verdict(r, parts[i].timeoutMs)}`);
		for (const miss of r.misses) log(`        ${miss}`);
	}
	const red = results.filter((r) => !r.ok).length;
	log(red ? `Release gate red: ${red} of ${parts.length} parts failed` : "Release gate green");
	return red ? 1 : 0;
}

// SIGHUP and SIGQUIT too: parts are detached, so a closed terminal or a group signal reaches only the gate.
export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"];
let stopping = false;

/** On a stop signal: no further part starts, the running one is killed, exit 1. */
export function stopOnSignals({ graceMs = 20_000 } = {}) {
	const stop = async (sig) => {
		if (stopping) return;
		stopping = true;
		console.log(`\nRelease gate stopped by ${sig}; stopping the running part`);
		await running?.kill(graceMs);
		process.exit(1);
	};
	for (const sig of STOP_SIGNALS) process.on(sig, stop);
	process.on("exit", () => running?.killNow());
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const reportDir = mkdtempSync(join(tmpdir(), "release-gate-"));
	stopOnSignals();
	console.log(`Reports in ${reportDir}`);
	process.exitCode = await runGate(releaseParts(reportDir));
}
