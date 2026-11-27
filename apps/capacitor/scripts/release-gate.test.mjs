// @vitest-environment node
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	collectMetrics,
	FRAMED_SPECS,
	filesWithTests,
	flakyCounter,
	judgeMetrics,
	listTests,
	NEW_READER_SPECS,
	RENDERER_SPECS,
	readThresholds,
	releaseParts,
	runGate,
	specMisses,
	specsWithoutTests,
} from "./release-gate.mjs";

const importsFramedTest = /import \{[^}]*\btest\b[^}]*\} from "[./]+\/helpers\/framed-page"/;

const APP_DIR = fileURLToPath(new URL("..", import.meta.url));

/** The spec files (as e2e/…) a Playwright part selects, from its own env and spec arguments. */
async function selectedSpecs(part) {
	const { report } = await listTests(
		part,
		part.args.filter((arg) => arg.endsWith(".spec.ts")),
	);
	if (!report) throw new Error(`could not list ${part.name}`);
	return [...filesWithTests(report)].map((file) => `e2e/${file}`);
}

const node = (name, script, extra = {}) => ({
	name,
	command: process.execPath,
	args: ["-e", script],
	timeoutMs: 20_000,
	...extra,
});
const options = { stdio: "ignore", graceMs: 1000, pollMs: 50, thresholds: { metrics: {} } };

async function gate(parts, extra = {}) {
	const lines = [];
	const code = await runGate(parts, { ...options, ...extra, log: (line) => lines.push(line) });
	return { code, out: lines.join("\n") };
}

const isAlive = (pid) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

const report = (annotations) => ({
	suites: [
		{
			suites: [
				{
					specs: [
						{
							file: "renderer-open.spec.ts",
							title: "open",
							tests: [{ results: [{ annotations }] }],
						},
					],
				},
			],
		},
	],
});
const metric = (metric, throttle, value) => ({
	type: "metric",
	description: JSON.stringify({ metric, throttle, value }),
});
const fps = { label: "fling median fps", atLeast: { 1: 55, 4: 50 } };

describe("release gate runner", () => {
	it("exits non-zero when one part fails and names every part with its result (ac-1, ac-2)", async () => {
		const { code, out } = await gate([
			node("first part", "process.exit(0)"),
			node("broken part", "process.exit(3)"),
			node("last part", "process.exit(0)"),
		]);
		expect(code).toBe(1);
		expect(out).toMatch(/PASS {2}first part/);
		expect(out).toMatch(/FAIL {2}broken part \(\d+ s, exit 3\)/);
		expect(out).toMatch(/PASS {2}last part/);
		expect(out).toContain("Release gate red: 1 of 3 parts failed");
	});

	it("names how many tests a part passed only on a retry (LESE-246 ac-2)", async () => {
		const summary = [
			"  1) [chromium] › e2e/position/lifecycle-lane.spec.ts:12:1 › I10 ──",
			"  \u001b[33m2 flaky\u001b[39m",
			"    [chromium] › e2e/position/lifecycle-lane.spec.ts:12:1 › I10",
			"  \u001b[32m40 passed\u001b[39m (2.1m)",
		].join("\n");
		const { code, out } = await gate([
			node("position harness", `process.stdout.write(${JSON.stringify(summary)})`),
			node("clean part", "console.log('  12 passed (3s)')"),
		]);
		expect(code).toBe(0);
		expect(out).toMatch(/PASS {2}position harness \(\d+ s, 2 retried \(flaky\)\)/);
		expect(out).toMatch(/PASS {2}clean part \(\d+ s\)/);
	});

	it("exits zero when every part passes", async () => {
		const { code, out } = await gate([node("only part", "process.exit(0)")]);
		expect(code).toBe(0);
		expect(out).toContain("Release gate green");
	});

	it("kills a part that outlives its timeout and fails it", async () => {
		const dir = mkdtempSync(join(tmpdir(), "release-gate-test-"));
		const pidFile = join(dir, "pid");
		const { code, out } = await gate([
			node(
				"hanging part",
				`require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`,
				{ timeoutMs: 500 },
			),
		]);
		expect(code).toBe(1);
		expect(out).toContain("TIME  hanging part");
		expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
	});

	it("stops a detached server a part leaves running", async () => {
		const dir = mkdtempSync(join(tmpdir(), "release-gate-test-"));
		const pidFile = join(dir, "pid");
		const server = `const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
			c.unref();
			require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
			setTimeout(() => process.exit(0), 1000);`;
		const { code, out } = await gate([node("leaky part", server)]);
		const pid = Number(readFileSync(pidFile, "utf8"));
		expect(code).toBe(0);
		expect(out).toContain("stopped 1 process(es) the part left running");
		expect(isAlive(pid)).toBe(false);
	});

	it("fails a metrics part that exits zero when a metric misses its threshold, naming metric, value and threshold (ac-3)", async () => {
		const dir = mkdtempSync(join(tmpdir(), "release-gate-test-"));
		const file = join(dir, "renderer.json");
		writeFileSync(
			file,
			JSON.stringify(report([metric("flingFps", 1, 58), metric("flingFps", 4, 42.13)])),
		);
		const { code, out } = await gate(
			[node("renderer performance", "process.exit(0)", { metricsReport: file })],
			{
				thresholds: { metrics: { flingFps: fps } },
			},
		);
		expect(code).toBe(1);
		expect(out).toMatch(/FAIL {2}renderer performance/);
		expect(out).toContain(
			"fling median fps at 4x CPU: measured 42.1, threshold >= 50 (renderer-open.spec.ts › open)",
		);
		expect(out).not.toContain("at 1x CPU");
	});

	it.each([
		"SIGHUP",
		"SIGQUIT",
		"SIGINT",
		"SIGTERM",
	])("on %s stops the running part's processes and starts no further part", async (sig) => {
		const dir = mkdtempSync(join(tmpdir(), "release-gate-test-"));
		const pidFile = join(dir, "pid");
		const nextFile = join(dir, "next");
		const server = `const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
				require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
				setInterval(() => {}, 1000);`;
		const parts = [
			node("hanging part", server),
			node("next part", `require("fs").writeFileSync(${JSON.stringify(nextFile)}, "")`),
		];
		const gateScript = `import { runGate, stopOnSignals } from ${JSON.stringify(new URL("./release-gate.mjs", import.meta.url).href)};
				stopOnSignals({ graceMs: 1000 });
				process.exitCode = await runGate(${JSON.stringify(parts)}, ${JSON.stringify({ ...options, thresholds: undefined })});`;
		const gateProcess = spawn(process.execPath, ["--input-type=module", "-e", gateScript], {
			stdio: "ignore",
		});
		const exited = new Promise((resolve) => gateProcess.on("exit", (code) => resolve(code)));
		while (!existsSync(pidFile) || !readFileSync(pidFile, "utf8"))
			await new Promise((r) => setTimeout(r, 50));
		gateProcess.kill(sig);
		expect(await exited).toBe(1);
		expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
		expect(existsSync(nextFile)).toBe(false);
	}, 20_000);
});

describe("flaky counter", () => {
	it("adds up the flaky lines of several Playwright runs, also split across chunks", () => {
		const counter = flakyCounter();
		counter.write("  1 fla");
		counter.write("ky\n  3 passed\n");
		counter.write("  2 flaky");
		expect(counter.total()).toBe(3);
	});

	it("ignores a test title that mentions flaky", () => {
		const counter = flakyCounter();
		counter.write("  ✓ 3 flaky network retries are absorbed (120ms)\n");
		expect(counter.total()).toBe(0);
	});
});

const LARGE_PDF_METRICS = [
	"pdfImportMs",
	"pdfFirstPageMs",
	"pdfRangeReadMs",
	"pdfRangeLatencyRatio",
	"pdfTurnLongTaskMs",
	"pdfLiveCanvases",
	"pdfHeapGrowthPct",
	"pdfRendererLost",
];

const COMIC_METRICS = [
	"comicFirstPageMs",
	"comicTurnLongTaskMs",
	"comicLivePixels",
	"comicLiveFrames",
	"comicRendererLost",
];

describe("renderer metrics against thresholds", () => {
	it("reads the measured values from a Playwright JSON report", () => {
		expect(
			collectMetrics(report([metric("openMs", 4, 900), { type: "measured", description: "{}" }])),
		).toEqual([
			{ metric: "openMs", throttle: 4, value: 900, test: "renderer-open.spec.ts › open" },
		]);
	});

	it("names an upper-bound miss and a metric that was never measured", () => {
		const thresholds = { metrics: { openMs: { label: "open (ms)", atMost: { 1: 500, 4: 1500 } } } };
		expect(
			judgeMetrics([{ metric: "openMs", throttle: 1, value: 612, test: "t" }], thresholds),
		).toEqual([
			"open (ms) at 1x CPU: measured 612, threshold <= 500 (t)",
			"open (ms) at 4x CPU: not measured",
		]);
	});

	it("fails a NaN metric, which arrives through the JSON report as null", () => {
		const thresholds = { metrics: { openMs: { label: "open (ms)", atMost: { 1: 500 } } } };
		const [measured] = collectMetrics(report([metric("openMs", 1, Number.NaN)]));
		expect(judgeMetrics([measured], thresholds)).toEqual([
			"open (ms) at 1x CPU: measured null, threshold <= 500 (renderer-open.spec.ts › open)",
		]);
	});

	it("runs the renderer specs alone: the release part opts them in, the parallel e2e leaves them out", () => {
		const renderer = releaseParts("/tmp/r").find((p) => p.name === "renderer performance");
		expect(renderer?.env?.E2E_RENDERER_PERF).toBe("1");
		expect(renderer?.args).toEqual(expect.arrayContaining(RENDERER_SPECS));
		const e2e = releaseParts("/tmp/r").find((p) => p.name === "e2e");
		expect(e2e?.env?.E2E_RENDERER_PERF).toBeUndefined();
	});

	it("builds the web server and smokes it on a throwaway Postgres, from the repo root (LESE-265)", () => {
		const built = releaseParts("/tmp/r").find((p) => p.name === "built server");
		const root = built?.cwd ?? "";
		expect(existsSync(join(root, "pnpm-workspace.yaml"))).toBe(true);
		expect(built?.args[0]).toBe("scripts/integration-pg.sh");
		expect(existsSync(join(root, built?.args[0] ?? ""))).toBe(true);
		expect(built?.args.slice(-2)).toEqual(["smoke:output", "--build"]);
	});

	it("fails a part whose filter selects no test in one of its specs, naming the spec (LESE-251 ac-1)", async () => {
		const { code, out } = await gate([
			node("filtered part", "process.exit(0)", { specs: ["e2e/position-fling.spec.ts"] }),
		]);
		expect(code).toBe(1);
		expect(out).toMatch(/FAIL {2}filtered part/);
		expect(out).toContain("e2e/position-fling.spec.ts");
	}, 60_000);

	it("selects a test in every spec of each part that names its specs, the 1 fps framed ones included (LESE-251 ac-1)", async () => {
		const named = releaseParts("/tmp/r").filter((p) => p.specs);
		expect(named.map((p) => p.name)).toEqual(
			expect.arrayContaining([
				"renderer performance",
				"format fidelity (Chromium)",
				"framed specs",
				"e2e",
			]),
		);
		for (const part of named) expect(await specMisses(part), part.name).toEqual([]);
	}, 120_000);

	it("names the specs a list report holds no test for", () => {
		const listed = {
			suites: [
				{ file: "a.spec.ts", specs: [{ tests: [{}] }] },
				{ file: "b.spec.ts", specs: [{ tests: [] }] },
				{ file: "c.spec.ts", suites: [{ file: "c.spec.ts", specs: [{ tests: [{}] }] }] },
			],
		};
		expect(
			specsWithoutTests(listed, [
				"e2e/a.spec.ts",
				"e2e/b.spec.ts",
				"e2e/c.spec.ts",
				"e2e/d.spec.ts",
			]),
		).toEqual(["e2e/b.spec.ts", "e2e/d.spec.ts"]);
	});

	it("forbids focused tests in every part", () => {
		for (const part of releaseParts("/tmp/r")) {
			expect(part.env?.E2E_FORBID_ONLY, part.name).toBe("1");
			if (part.args.includes("vitest")) expect(part.args, part.name).toContain("--allowOnly=false");
		}
	});

	it("runs the framed specs one at a time with a retry; the parallel e2e leaves them out", () => {
		const framed = releaseParts("/tmp/r").find((p) => p.name === "framed specs");
		expect(framed?.env?.E2E_FRAMED).toBe("1");
		expect(framed?.args).toEqual(expect.arrayContaining([...FRAMED_SPECS, "--workers", "1"]));
		expect(framed?.args.join(" ")).toContain("--retries 1");
		const e2e = releaseParts("/tmp/r").find((p) => p.name === "e2e");
		expect(e2e?.env?.E2E_FRAMED).toBeUndefined();
	});

	it("gives every position spec framed-page's retry guard, since the position harness retries", () => {
		const dir = fileURLToPath(new URL("../e2e/position", import.meta.url));
		const unguarded = readdirSync(dir)
			.filter((f) => f.endsWith(".spec.ts"))
			.filter((f) => !importsFramedTest.test(readFileSync(join(dir, f), "utf8")));
		expect(unguarded).toEqual([]);
	});

	it("lists every spec outside e2e/position that opens a framed page", () => {
		const app = fileURLToPath(new URL("..", import.meta.url));
		const framed = readdirSync(join(app, "e2e"))
			.filter((f) => f.endsWith(".spec.ts"))
			.filter((f) => importsFramedTest.test(readFileSync(join(app, "e2e", f), "utf8")))
			.map((f) => `e2e/${f}`);
		expect([...FRAMED_SPECS].sort()).toEqual(framed.sort());
	});

	it("runs every new-reader spec in the parallel e2e, each with the new reader switched on", () => {
		const e2e = releaseParts("/tmp/r").find((p) => p.name === "e2e");
		expect(e2e?.specs).toEqual(NEW_READER_SPECS);
		for (const spec of NEW_READER_SPECS)
			expect(readFileSync(join(APP_DIR, spec), "utf8"), spec).toContain(
				'"lesefluss:labs-new-reader", ',
			);
	});

	it("runs every e2e spec in exactly one Playwright part, format fidelity also in its own", async () => {
		const parts = releaseParts("/tmp/r").filter((p) =>
			["renderer performance", "format fidelity (Chromium)", "framed specs", "e2e"].includes(
				p.name,
			),
		);
		const runs = new Map();
		for (const part of parts)
			for (const spec of await selectedSpecs(part))
				runs.set(spec, [...(runs.get(spec) ?? []), part.name]);
		const specs = readdirSync(join(APP_DIR, "e2e"))
			.filter((f) => f.endsWith(".spec.ts"))
			.map((f) => `e2e/${f}`);
		const exceptions = {
			"e2e/format-fidelity.spec.ts": ["e2e", "format fidelity (Chromium)"],
			// A measurement that asserts nothing: run by hand with `pnpm e2e:dbscale`.
			"e2e/db-scale.spec.ts": [],
		};
		for (const spec of specs) {
			const ran = (runs.get(spec) ?? []).sort();
			if (spec in exceptions) expect(ran, spec).toEqual(exceptions[spec]);
			else expect(ran, spec).toHaveLength(1);
		}
	}, 120_000);

	it("passes values on the threshold", () => {
		const thresholds = { metrics: { flingFps: fps } };
		const at = [
			{ metric: "flingFps", throttle: 1, value: 55, test: "t" },
			{ metric: "flingFps", throttle: 4, value: 50, test: "t" },
		];
		expect(judgeMetrics(at, thresholds)).toEqual([]);
	});

	it("covers every metric of the ticket at both throttles in thresholds.json", () => {
		const { metrics } = readThresholds();
		expect(Object.keys(metrics).sort()).toEqual(
			[
				"flingFps",
				"flingFrameP95",
				"fontChangeMs",
				"longTasks",
				"memoryGrowthMb",
				"memoryMb",
				"openMs",
				"turnP95",
				...LARGE_PDF_METRICS,
				...COMIC_METRICS,
			].sort(),
		);
		for (const name of [
			"flingFps",
			"flingFrameP95",
			"longTasks",
			"turnP95",
			"openMs",
			"fontChangeMs",
		]) {
			expect(Object.keys(metrics[name].atLeast ?? metrics[name].atMost)).toEqual(["1", "4"]);
		}
	});

	it("budgets each large-PDF page-view metric unthrottled, as a ceiling (LESE-262.26)", () => {
		const { metrics } = readThresholds();
		for (const name of LARGE_PDF_METRICS) {
			expect(metrics[name].atLeast).toBeUndefined();
			expect(Object.keys(metrics[name].atMost)).toEqual(["1"]);
		}
		expect(metrics.pdfFirstPageMs.atMost["1"]).toBe(1500);
		expect(metrics.pdfRangeReadMs.atMost["1"]).toBe(10);
		expect(metrics.pdfRangeLatencyRatio.atMost["1"]).toBe(1.2);
		expect(metrics.pdfLiveCanvases.atMost["1"]).toBe(8);
		expect(metrics.pdfHeapGrowthPct.atMost["1"]).toBe(20);
		expect(metrics.pdfTurnLongTaskMs.atMost["1"]).toBe(200);
		expect(metrics.pdfRendererLost.atMost["1"]).toBe(0);
	});

	it("budgets each comic page-view metric unthrottled, as a ceiling (LESE-263.8)", () => {
		const { metrics } = readThresholds();
		for (const name of COMIC_METRICS) {
			expect(metrics[name].atLeast).toBeUndefined();
			expect(Object.keys(metrics[name].atMost)).toEqual(["1"]);
		}
		expect(metrics.comicFirstPageMs.atMost["1"]).toBe(1500);
		expect(metrics.comicTurnLongTaskMs.atMost["1"]).toBe(200);
		expect(metrics.comicLivePixels.atMost["1"]).toBe(8);
		expect(metrics.comicLiveFrames.atMost["1"]).toBe(3);
		expect(metrics.comicRendererLost.atMost["1"]).toBe(0);
	});

	it("names the comic fixture whose live frames are over budget", () => {
		const thresholds = readThresholds();
		const test = "renderer-comic-pages.spec.ts › fixed-layout picture book";
		expect(
			judgeMetrics([{ metric: "comicLiveFrames", throttle: 1, value: 5, test }], thresholds),
		).toContain(
			`comic live page frames after the turns at 1x CPU: measured 5, threshold <= 3 (${test})`,
		);
	});

	it("names a renderer loss and a missed large-PDF budget", () => {
		const thresholds = readThresholds();
		const test = "renderer-pdf-pages.spec.ts › text PDF at the cap";
		const misses = judgeMetrics(
			[
				{ metric: "pdfRendererLost", throttle: 1, value: 1, test },
				{ metric: "pdfFirstPageMs", throttle: 1, value: 2400, test },
			],
			thresholds,
		);
		expect(misses).toContain(
			`large PDF renderer losses at 1x CPU: measured 1, threshold <= 0 (${test})`,
		);
		expect(misses).toContain(
			`large PDF first page (ms) at 1x CPU: measured 2400, threshold <= 1500 (${test})`,
		);
	});
});
