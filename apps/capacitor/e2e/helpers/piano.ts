import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Page, Route } from "@playwright/test";
import manifest from "../../src/services/ambience/pieces.json" with { type: "json" };

const MB = 1024 * 1024;
const PIECES = [
	["bach-prelude", "Johann Sebastian Bach", "Prelude in C major"],
	["beethoven-moonlight", "Ludwig van Beethoven", "Moonlight Sonata, first movement"],
	["satie-gymnopedie", "Erik Satie", "Gymnopédie No. 1"],
].map(([id, composer, title], i) => {
	const body = Buffer.alloc(3 * MB, i + 1);
	const hash = createHash("sha256").update(body).digest("hex");
	return { id, composer, title, hash, bytes: body.length, body };
});

/** A piece as the engine reports it; its bytes are not audio, so only the fake engine plays it. */
const inApp = ({ body: _, ...piece }: (typeof PIECES)[number]) => ({
	...piece,
	performer: "A pianist",
	licence: "CC0 1.0",
	licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
	page: "https://example.org/",
	changes: "none",
	original: { download: "", sha256: "" },
	seconds: 100,
	lufs: -20,
	rangeLu: 5,
	truePeakDb: -3,
	segments: [{ offset: 0, bytes: piece.bytes }],
});
export const PIANO = PIECES.map(inApp);

type Answer = "serve" | "hold" | "missing" | "unreachable";
const CORS = { "access-control-allow-origin": "*" };

/** Gives the app three pieces and stands in for the catalog that serves them. Before the first goto. */
export async function stubPiano(page: Page) {
	const catalog = {
		index: "serve" as Answer,
		/** What each piece answers, in the order they are fetched. */
		pieces: ["serve", "serve", "serve"] as Answer[],
		requests: [] as string[],
	};
	const held = new Set<() => void>();
	const answer = async (route: Route, how: () => Answer, body: string | Buffer) => {
		while (how() === "hold") await new Promise<void>((resolve) => held.add(resolve));
		const now = how();
		// The app may have cancelled the request meanwhile.
		if (now === "unreachable") await route.abort("internetdisconnected").catch(() => {});
		else if (now === "missing") await route.fulfill({ status: 404, headers: CORS }).catch(() => {});
		else await route.fulfill({ body, headers: CORS }).catch(() => {});
	};
	await page.route("**/music/index.json", (route) =>
		answer(
			route,
			() => catalog.index,
			JSON.stringify({ files: PIECES.map(({ hash }) => hash), withdrawn: [] }),
		),
	);
	await page.route("**/music/*.mp3", (route) => {
		const url = route.request().url();
		const i = PIECES.findIndex(({ hash }) => url.includes(hash));
		if (i < 0) throw new Error(`no stubbed piece at ${url}`);
		catalog.requests.push(PIECES[i].id);
		return answer(route, () => catalog.pieces[i], PIECES[i].body);
	});
	await page.addInitScript((pieces) => {
		(window as { __lesefluss_e2e_pieces?: unknown }).__lesefluss_e2e_pieces = pieces;
	}, PIANO);
	return {
		requests: catalog.requests,
		set(next: { index?: Answer; pieces?: Answer[] }) {
			Object.assign(catalog, next);
			for (const release of held) release();
			held.clear();
		},
	};
}

/** The device loses its connection, not only the way to the catalog. */
export const goOffline = (page: Page) =>
	page.evaluate(() => {
		Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
		window.dispatchEvent(new Event("offline"));
	});

const { pieces } = manifest;

/** Read from the source: pieces.ts needs Vite's `import.meta.env`. */
function isPianoOn() {
	const file = new URL("../../src/services/ambience/pieces.ts", import.meta.url);
	const constant = /IS_PIANO_ON: boolean = (true|false);/.exec(readFileSync(file, "utf8"));
	if (!constant) throw new Error("no IS_PIANO_ON in pieces.ts");
	return constant[1] === "true" && !manifest.draft;
}

/** What the app ships, as the mixer names it. */
export const SHIPPED = {
	isOn: isPianoOn(),
	pieces,
	titles: pieces.map(
		({ composer, title }) =>
			`${composer.split(" ").at(-1)}: ${title.replace(/, (BWV|Op\.) \d+( No\. \d+)?/, "")}`,
	),
	count: `${pieces.length} calm pieces`,
	size: `${(pieces.reduce((sum, { bytes }) => sum + bytes, 0) / MB).toFixed(1)} MB`,
};

/** Serves the shipped pieces from the repo, `delayMs` each. Before the first goto. */
export async function serveShippedPieces(page: Page, delayMs = 0) {
	const music = new URL("../../../catalog/music/", import.meta.url);
	const files = pieces.map(({ hash }) => hash);
	await page.route("**/music/index.json", (route) =>
		route.fulfill({ json: { files, withdrawn: [] }, headers: CORS }),
	);
	await page.route("**/music/*.mp3", async (route) => {
		await new Promise((resolve) => setTimeout(resolve, delayMs));
		const name = new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
		const body = readFileSync(new URL(name, music));
		await route.fulfill({ body, headers: CORS }).catch(() => {});
	});
}

/** A build with piano switched off. Before the first goto. */
export async function switchPianoOff(page: Page) {
	await page.addInitScript(() => {
		(window as { __lesefluss_e2e_pieces?: unknown }).__lesefluss_e2e_pieces = [];
	});
}
