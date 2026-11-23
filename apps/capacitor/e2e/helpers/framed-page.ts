import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type BrowserContext,
	test as base,
	chromium,
	type Page,
	type TestInfo,
} from "@playwright/test";

export type FramedPage = {
	page: Page;
	context: BrowserContext;
	/** Issue a frame every `ms` from now on; 16 is about 60 fps. */
	setFrameMs: (ms: number) => void;
};

type Options = {
	viewport?: { width: number; height: number };
	hasTouch?: boolean;
};

/**
 * Longer than any frame a loaded machine takes at 1 fps. A frame pending this
 * long never completes: headless Chromium's BeginFrameControl wedges after a
 * slow frame under CPU contention, with the page's main thread idle (LESE-243).
 */
const FRAME_STALL_MS = 15_000;
/**
 * A test that fails within its own shorter wait while a frame is stuck ends
 * before FRAME_STALL_MS; a frame pending this long at teardown is a stall too.
 */
const TEARDOWN_STALL_MS = 3_000;

type PendingFrame = { frame: number; since: number; frameMs: number };
type Pump = {
	page?: Page;
	context: BrowserContext;
	pending: PendingFrame | null;
	reported: boolean;
};

const stallMarker = (info: TestInfo, retry = info.retry) =>
	join(info.project.outputDir, ".frame-stalls", `${info.testId.replace(/[^\w-]/g, "_")}-${retry}`);

/**
 * Tells a Chromium frame stall from a page that hangs: only the stall leaves
 * the frame pending while the main thread answers, and only a stall earns the
 * test its retry. A frame a long task held up finishes once the task ends.
 */
async function reportStall(pump: Pump, info: TestInfo) {
	const { page, pending } = pump;
	if (pump.reported || !page || !pending) return;
	pump.reported = true;
	const { frame, since, frameMs } = pending;
	const asked = Date.now();
	const answered = await Promise.race([
		page.evaluate(() => document.visibilityState).then(() => Date.now() - asked),
		new Promise<null>((r) => setTimeout(() => r(null), 2000)),
	]).catch(() => null);
	if (answered !== null) await new Promise((r) => setTimeout(r, 1000));
	const stuck = answered !== null && pump.pending?.frame === frame;
	const thread =
		answered === null
			? "main thread did not answer in 2 s"
			: stuck
				? `main thread answered in ${answered} ms, frame still pending`
				: `main thread answered in ${answered} ms, then the frame completed`;
	console.error(
		`[framed-page] ${info.titlePath.join(" › ")}: frame ${frame} at ${frameMs} ms pending for ${asked - since} ms, ${thread}; closing the page`,
	);
	info.annotations.push({ type: "frame stall", description: `frame ${frame}, ${thread}` });
	if (!stuck) return;
	mkdirSync(join(stallMarker(info), ".."), { recursive: true });
	writeFileSync(stallMarker(info), `frame ${frame}\n`);
}

/**
 * `framedPage(options)` opens a page whose frames the test issues through CDP
 * BeginFrameControl, so a slow device's frame rate runs headless: scroll
 * events, ResizeObserver callbacks and rAF wait for the next issued frame while
 * the page's timers keep real time. It starts at about 60 fps with the project's
 * `use` settings (Playwright traces it like any context), and is closed after the test.
 *
 * A frame that stalls closes the page, so the test fails at once instead of at
 * its timeout. A run with retries retries only a test whose last attempt failed
 * that way; any other failure stays failed.
 */
export const test = base.extend<{
	framedPage: (options?: Options) => Promise<FramedPage>;
	retryOnlyAfterStall: undefined;
}>({
	retryOnlyAfterStall: [
		// biome-ignore lint/correctness/noEmptyPattern: Playwright reads a fixture's dependencies from this pattern
		async ({}, use, info) => {
			if (info.retry > 0 && !existsSync(stallMarker(info, info.retry - 1)))
				throw new Error("retried after a failure that was not a frame stall: the failure stands");
			await use(undefined);
		},
		{ auto: true },
	],
	framedPage: async ({ baseURL, viewport, hasTouch }, use, info) => {
		const pumps: Pump[] = [];
		await use(async (options = {}) => {
			const context = await chromium.launchPersistentContext("", {
				baseURL,
				viewport: options.viewport ?? viewport,
				hasTouch: options.hasTouch ?? hasTouch,
				args: ["--enable-begin-frame-control", "--run-all-compositor-stages-before-draw"],
			});
			const pump: Pump = { context, pending: null, reported: false };
			pumps.push(pump);
			const opener = context.pages()[0] ?? (await context.newPage());
			const created = context.waitForEvent("page");
			const cdp = await context.newCDPSession(opener);
			await cdp.send("Target.createTarget", { url: "about:blank", enableBeginFrameControl: true });
			const page = await created;
			await opener.close();
			const frames = await context.newCDPSession(page);
			let frameMs = 16;
			pump.page = page;
			let open = true;
			context.on("close", () => {
				open = false;
			});
			void (async () => {
				for (let frame = 1; open; frame++) {
					pump.pending = { frame, since: Date.now(), frameMs };
					const sent = frames
						.send("HeadlessExperimental.beginFrame", { interval: frameMs })
						.catch(() => {});
					let stalled: ReturnType<typeof setTimeout> | undefined;
					const stall = new Promise<"stalled">((r) => {
						stalled = setTimeout(() => r("stalled"), FRAME_STALL_MS);
					});
					const outcome = await Promise.race([sent, stall]);
					clearTimeout(stalled);
					if (outcome === "stalled") {
						if (!open) return;
						await reportStall(pump, info);
						await context.close();
						return;
					}
					pump.pending = null;
					await new Promise((r) => setTimeout(r, frameMs));
				}
			})();
			return {
				page,
				context,
				setFrameMs: (ms) => {
					frameMs = ms;
				},
			};
		});
		for (const pump of pumps) {
			const since = pump.pending?.since ?? Date.now();
			if (Date.now() - since > TEARDOWN_STALL_MS && !pump.page?.isClosed())
				await reportStall(pump, info);
			await pump.context.close();
		}
	},
});
