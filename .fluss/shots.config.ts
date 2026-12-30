import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { STUB_CATALOG_ID, stubCatalog, stubMusic } from "./shots/catalog";
import { defineShots, type ShotContext, type ShotScreen } from "./shots/define";
import { DICTIONARIES_SINCE, importShotDictionary } from "./shots/dictionary";
import {
	bookId,
	COLLECTION_ID,
	type DataState,
	ensureLibrary,
	NAME_SHIM,
	SERIAL_ID,
	seedLibrary,
} from "./shots/library";
import { AMBIENCE_SINCE, newReaderScreens } from "./shots/reader";

const APP = "apps/capacitor";
const SRC = `${APP}/src`;
const SHELL = [
	`${SRC}/components/**`,
	`${SRC}/theme/**`,
	`${SRC}/contexts/**`,
	`${SRC}/pages/_shared/**`,
	"packages/ui/src/**",
];

// Commits that added a route after v2.1.1; before them the screen is not-in-ref.
const SINCE = {
	speedTest: "24c5d91c",
	wishlist: "9ab3f517",
	allSeries: "ce68dd85",
	bookEdit: "8326f9dd",
	importPage: "8326f9dd",
	collections: "cc63c80e",
	smartShelves: "7a9ce4b2",
	goalsAndStats: "3bfec482",
	speedAndDiagnostics: "3b775e98",
	collectionPage: "f72ee32c",
	storage: "d834cab6",
	pianoCredits: "b621f1e9",
};

const IPHONE_SAFARI_UA =
	"Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";

// Init scripts outlive the screen in the shared context, so the override only fires on a URL that asks for it.
async function emulateIphoneSafari(page: Page): Promise<void> {
	await page.addInitScript({ content: NAME_SHIM });
	await page.addInitScript((ua) => {
		if (!new URLSearchParams(location.search).has("shot-iphone")) return;
		Object.defineProperty(navigator, "userAgent", { get: () => ua });
		Object.defineProperty(navigator, "platform", { get: () => "iPhone" });
		Object.defineProperty(navigator, "maxTouchPoints", { get: () => 5 });
	}, IPHONE_SAFARI_UA);
}

const NEEDS_ACCOUNT = "needs a signed-in account; the capture has no sync server";

// Tailwind variants like motion-safe:animate-spin keep the name only inside the class.
const BUSY = '[class*="animate-spin"], [class*="animate-pulse"], [aria-busy="true"]';

/** Spinners, skeletons, busy regions and the app's "Opening your library" screen gone, then 300 ms. */
async function settled(page: Page): Promise<void> {
	await page.waitForFunction(
		(busy) =>
			document.querySelector("#root")?.childElementCount &&
			!document.body.innerText.includes("Opening your library") &&
			![...document.querySelectorAll(busy)].some((el) => (el as HTMLElement).offsetParent !== null),
		BUSY,
		{ timeout: 15_000, polling: 100 },
	);
	await page.waitForTimeout(300);
}

type ScreenSpec = {
	id: string;
	area: string;
	route: string;
	url: (ctx: ShotContext) => string;
	paths: string[];
	state?: DataState;
	since?: string;
	until?: string;
	/** What the screen shows once its data loaded; the generic settle runs after it. */
	wait?: (page: Page) => Promise<unknown>;
	before?: (page: Page) => Promise<void>;
	/** Writes to the database (the reader saves its position), so the next screen restores. */
	dirty?: boolean;
};

function screen(s: ScreenSpec): ShotScreen<Page> {
	return {
		id: s.id,
		area: s.area,
		route: s.route,
		...(s.state && s.state !== "full" ? { dataState: s.state } : {}),
		...(s.since ? { since: s.since } : {}),
		...(s.until ? { until: s.until } : {}),
		paths: [...s.paths, ...SHELL],
		go: async (page, ctx) => {
			await ensureLibrary(page, ctx, s.state ?? "full", { dirty: s.dirty });
			await s.before?.(page);
			await page.goto(new URL(s.url(ctx), ctx.baseUrl).href);
		},
		ready: async (page) => {
			await s.wait?.(page);
			await settled(page);
		},
		capture: "fullPage",
	};
}

const pages = (...dirs: string[]) => dirs.map((d) => `${SRC}/pages/${d}/**`);
const routeFile = (file: string) => `${SRC}/routes/${file}`;
const fixed = (url: string) => () => url;
const heading = (name: string | RegExp) => (page: Page) =>
	page.getByRole("heading", { name }).first().waitFor({ timeout: 15_000 });
const text = (value: string) => (page: Page) =>
	page.getByText(value).first().waitFor({ timeout: 15_000 });
const fieldValue = (value: string) => (page: Page) =>
	page.waitForFunction(
		(v) => [...document.querySelectorAll("input")].some((el) => el.value === v),
		value,
		{ timeout: 15_000 },
	);
const bookCard = (page: Page) =>
	page.locator("[data-book-title]").first().waitFor({ timeout: 15_000 });

const settings = (
	slug: string,
	title: string | RegExp,
	since?: string,
	extraPaths: string[] = [],
	before?: ScreenSpec["before"],
): ShotScreen<Page> =>
	screen({
		id: `settings-${slug || "index"}`,
		area: "settings",
		route: `/tabs/settings/${slug}`,
		url: fixed(`/tabs/settings/${slug}`),
		paths: [routeFile(`tabs/settings/${slug || "index"}.tsx`), ...pages("settings"), ...extraPaths],
		since,
		before,
		wait: heading(title),
	});

const READER_PATHS = [
	routeFile("tabs/reader.$id.tsx"),
	...pages("reader"),
	`${SRC}/reader/**`,
	`${SRC}/services/ambience/**`,
	...["reader-view", "page-books", "book-text-holds"].map((name) => `${SRC}/services/${name}.ts`),
	...["dictionary", "tts", "page-maps", "originals", "serial-scrapers"].map(
		(dir) => `${SRC}/services/${dir}/**`,
	),
	`${SRC}/services/position-*.ts`,
];

const library = (state: DataState): ShotScreen<Page> =>
	screen({
		id: state === "full" ? "library" : `library-${state}`,
		area: "library",
		route: "/tabs/library/",
		url: fixed("/tabs/library"),
		paths: [routeFile("tabs/library/index.tsx"), ...pages("library")],
		state,
		wait:
			state === "empty"
				? (page) => page.getByRole("button", { name: "Add book" }).first().waitFor()
				: bookCard,
	});

const SITE = "apps/web/src";
const SITE_BUILD = ".fluss/shots/site/build.mjs";

/** The website's privacy page without its header and footer (site/build.mjs); the website has no dark theme. */
const privacyPage: ShotScreen<Page> = {
	id: "site-privacy",
	area: "website",
	route: "/privacy",
	paths: [
		`${SITE}/routes/privacy/**`,
		`${SITE}/components/legal-page.tsx`,
		`${SITE}/styles/**`,
		"packages/ui/src/styles/**",
		".fluss/shots/site/**",
	],
	// A ref before site/build.mjs answers this address with the app.
	probe: async (page, ctx) => {
		await page.goto(new URL("/site/privacy.html", ctx.baseUrl).href);
		return (await page.title()) === "Privacy - Lesefluss";
	},
	go: async (page, ctx) => {
		await page.goto(new URL("/site/privacy.html", ctx.baseUrl).href);
	},
	ready: heading("Privacy"),
	capture: "fullPage",
};

export default defineShots<Page>({
	app: APP,
	playwright: APP,
	commands: [
		{
			// setup:web copies sql-wasm.wasm, which the build refuses to run without.
			build: `pnpm --filter lesefluss run setup:web && pnpm --filter lesefluss build && if [ -f ${SITE_BUILD} ]; then pnpm install --offline --frozen-lockfile --filter 'lesefluss...' --filter '@lesefluss/web...' && node ${SITE_BUILD}; fi`,
			serve:
				"pnpm --filter lesefluss exec vite preview --port {port} --strictPort --host 127.0.0.1",
		},
	],
	seed: seedLibrary,
	// First paint only; the database's reader_theme, which ensureLibrary sets, is the app's theme.
	themeScript: (theme) =>
		`try { localStorage.setItem("app-theme", ${JSON.stringify(theme)}); } catch {}`,
	timeouts: { cellMs: 40_000 },
	screens: [
		library("empty"),
		library("few"),
		library("full"),
		screen({
			id: "library-stats",
			area: "library",
			route: "/tabs/library/stats",
			url: fixed("/tabs/library/stats"),
			paths: [routeFile("tabs/library/stats.tsx"), ...pages("library/stats")],
			// From here on the route only redirects to /tabs/stats.
			until: SINCE.goalsAndStats,
		}),
		screen({
			id: "library-search",
			area: "library",
			route: "/tabs/library/search",
			url: fixed("/tabs/library/search?q=the"),
			paths: [
				routeFile("tabs/library/search.tsx"),
				...pages("library/search"),
				`${SRC}/components/search/**`,
			],
			wait: heading("Books"),
		}),
		screen({
			id: "all-series",
			area: "library",
			route: "/tabs/library/all-series",
			url: fixed("/tabs/library/all-series"),
			paths: [routeFile("tabs/library/all-series.tsx"), ...pages("library")],
			since: SINCE.allSeries,
		}),
		screen({
			id: "serial",
			area: "library",
			route: "/tabs/library/series/$id",
			url: fixed(`/tabs/library/series/${SERIAL_ID}`),
			paths: [routeFile("tabs/library/series.$id.tsx"), ...pages("library")],
			wait: heading("The Lantern Road"),
		}),
		screen({
			id: "book-detail",
			area: "library",
			route: "/tabs/library/book/$id",
			url: (ctx) => `/tabs/library/book/${bookId(ctx, "The Time Machine")}`,
			paths: [routeFile("tabs/library/book.$id.tsx"), ...pages("library")],
			// The reading chart animates with react-spring, which reduced motion does not stop.
			wait: async (page) => {
				await heading("The Time Machine")(page);
				await page.waitForTimeout(1_500);
			},
		}),
		screen({
			id: "book-edit",
			area: "library",
			route: "/tabs/library/book/$id/edit",
			url: (ctx) => `/tabs/library/book/${bookId(ctx, "The Time Machine")}/edit`,
			paths: [routeFile("tabs/library/book.$id_.edit.tsx"), ...pages("library")],
			since: SINCE.bookEdit,
			wait: fieldValue("The Time Machine"),
		}),
		screen({
			id: "import",
			area: "library",
			route: "/tabs/library/import",
			url: fixed("/tabs/library/import"),
			paths: [routeFile("tabs/library/import.tsx"), ...pages("library")],
			since: SINCE.importPage,
		}),
		screen({
			id: "collection-new",
			area: "library",
			route: "/tabs/library/collections/new",
			url: fixed("/tabs/library/collections/new"),
			paths: [routeFile("tabs/library/collections.new.tsx"), ...pages("library")],
			since: SINCE.collections,
		}),
		screen({
			id: "collection",
			area: "library",
			route: "/tabs/library/collections/$id/",
			url: fixed(`/tabs/library/collections/${COLLECTION_ID}`),
			paths: [routeFile("tabs/library/collections.$id.index.tsx"), ...pages("library")],
			since: SINCE.collectionPage,
			wait: text("Gothic and strange"),
		}),
		screen({
			id: "collection-add",
			area: "library",
			route: "/tabs/library/collections/$id/add",
			url: fixed(`/tabs/library/collections/${COLLECTION_ID}/add`),
			paths: [routeFile("tabs/library/collections.$id.add.tsx"), ...pages("library")],
			since: SINCE.collections,
			wait: text("Add to Gothic and strange"),
		}),
		screen({
			id: "collection-edit",
			area: "library",
			route: "/tabs/library/collections/$id/edit",
			url: fixed(`/tabs/library/collections/${COLLECTION_ID}/edit`),
			paths: [routeFile("tabs/library/collections.$id.edit.tsx"), ...pages("library")],
			since: SINCE.collections,
			wait: fieldValue("Gothic and strange"),
		}),
		screen({
			id: "shelf-new",
			area: "library",
			route: "/tabs/library/shelves/new",
			url: fixed("/tabs/library/shelves/new"),
			paths: [routeFile("tabs/library/shelves.new.tsx"), ...pages("library")],
			since: SINCE.smartShelves,
		}),
		screen({
			id: "stats",
			area: "stats",
			route: "/tabs/stats",
			url: fixed("/tabs/stats"),
			paths: [routeFile("tabs/stats.tsx"), ...pages("library/stats"), `${SRC}/services/stats/**`],
			since: SINCE.goalsAndStats,
			wait: text("Totals"),
		}),
		screen({
			id: "explore",
			area: "explore",
			route: "/tabs/explore/",
			url: fixed("/tabs/explore"),
			paths: [
				routeFile("tabs/explore/index.tsx"),
				...pages("explore"),
				`${SRC}/services/catalog/**`,
			],
			before: stubCatalog,
			wait: text("Pride and Prejudice"),
		}),
		screen({
			id: "explore-search",
			area: "explore",
			route: "/tabs/explore/",
			url: fixed("/tabs/explore?q=the&scope=catalog"),
			paths: [
				routeFile("tabs/explore/index.tsx"),
				...pages("explore"),
				`${SRC}/services/catalog/**`,
			],
			before: stubCatalog,
			wait: text("The Time Machine"),
		}),
		screen({
			id: "explore-book",
			area: "explore",
			route: "/tabs/explore/book/$catalogId",
			url: fixed(`/tabs/explore/book/${encodeURIComponent(STUB_CATALOG_ID)}`),
			paths: [routeFile("tabs/explore/book.$catalogId.tsx"), ...pages("explore")],
			before: stubCatalog,
			wait: heading("Frankenstein"),
		}),
		screen({
			id: "explore-tags",
			area: "explore",
			route: "/tabs/explore/tags",
			url: fixed("/tabs/explore/tags"),
			paths: [routeFile("tabs/explore/tags.tsx"), ...pages("explore")],
			before: stubCatalog,
		}),
		screen({
			id: "explore-web-novels",
			area: "explore",
			route: "/tabs/explore/web-novels",
			url: fixed("/tabs/explore/web-novels"),
			paths: [routeFile("tabs/explore/web-novels.tsx"), ...pages("explore")],
		}),
		screen({
			id: "wishlist",
			area: "explore",
			route: "/tabs/explore/wishlist",
			url: fixed("/tabs/explore/wishlist"),
			paths: [routeFile("tabs/explore/wishlist.tsx"), ...pages("explore")],
			since: SINCE.wishlist,
		}),
		screen({
			id: "social",
			area: "social",
			route: "/tabs/social/",
			url: fixed("/tabs/social"),
			paths: [routeFile("tabs/social/index.tsx"), ...pages("social")],
		}),
		settings("", "Settings"),
		settings("general", "General"),
		settings("appearance", "Appearance"),
		settings("reader", "Reader"),
		settings("rsvp", /RSVP/),
		settings("read-aloud", "Listen"),
		settings(
			"ambient-sound",
			"Ambient sound",
			AMBIENCE_SINCE,
			[`${SRC}/services/ambience/**`],
			stubMusic,
		),
		settings("goals", /Goals/, SINCE.goalsAndStats, pages("library/reading-goal")),
		settings("speed", /Speed/, SINCE.speedAndDiagnostics),
		settings("notifications", "Notifications"),
		settings("sync", "Lesefluss cloud"),
		settings("social", /Social/),
		screen({
			// Signed out, the social gate shows under the page's own header.
			id: "settings-social-visibility",
			area: "settings",
			route: "/tabs/settings/social/visibility",
			url: fixed("/tabs/settings/social/visibility"),
			paths: [
				routeFile("tabs/settings/social_.visibility.tsx"),
				...pages("settings"),
				`${SRC}/pages/social/social-gate.tsx`,
			],
			wait: heading("Who sees what"),
		}),
		settings("export", "Backup & export"),
		settings("storage", "Your storage", SINCE.storage),
		settings("search", "Search", undefined, [`${SRC}/services/search/text-index*.ts`]),
		settings("dictionaries", "Dictionaries", undefined, [`${SRC}/services/dictionaries/**`]),
		screen({
			id: "settings-dictionaries-few",
			area: "settings",
			route: "/tabs/settings/dictionaries",
			url: fixed("/tabs/settings/dictionaries"),
			paths: [
				routeFile("tabs/settings/dictionaries.tsx"),
				...pages("settings"),
				`${SRC}/services/dictionaries/**`,
			],
			state: "few",
			since: DICTIONARIES_SINCE,
			dirty: true,
			wait: importShotDictionary,
		}),
		settings("diagnostics", /Diagnostics/, SINCE.speedAndDiagnostics),
		settings("licenses", "Open source licenses", undefined, [`${SRC}/services/ambience/pieces.*`]),
		screen({
			id: "settings-licenses-piano",
			area: "settings",
			route: "/tabs/settings/licenses",
			url: fixed("/tabs/settings/licenses"),
			paths: [routeFile("tabs/settings/licenses.tsx"), `${SRC}/services/ambience/pieces.*`],
			since: SINCE.pianoCredits,
			wait: async (page) => {
				await heading("Open source licenses")(page);
				// Before the pieces shipped the row is missing, and the shot shows the page without it.
				const recordings = page.getByRole("button", { name: "Piano recordings" });
				if (await recordings.isVisible()) await recordings.click();
			},
		}),
		screen({
			id: "onboarding",
			area: "onboarding",
			route: "/onboarding",
			url: fixed("/onboarding"),
			paths: [routeFile("onboarding.tsx"), ...pages("onboarding")],
		}),
		screen({
			id: "install",
			area: "onboarding",
			route: "/install",
			url: fixed("/install?shot-iphone"),
			paths: [routeFile("install.tsx"), ...pages("install")],
			before: emulateIphoneSafari,
			wait: heading("Add Lesefluss to your Home Screen"),
		}),
		screen({
			id: "speed-test",
			area: "onboarding",
			route: "/speed-test",
			url: fixed("/speed-test"),
			paths: [routeFile("speed-test.tsx"), ...pages("speed-test")],
			since: SINCE.speedTest,
		}),
		privacyPage,
		...newReaderScreens({ paths: [...READER_PATHS, ...SHELL], settled }),
	],
	routes: {
		list: (root) => {
			const tree = readFileSync(join(root, SRC, "routeTree.gen.ts"), "utf8");
			const block = /^ {2}fullPaths:\n((?: {4}\| '[^']*'\n)+)/m.exec(tree)?.[1] ?? "";
			const paths = [...block.matchAll(/'([^']*)'/g)].map((m) => m[1] as string);
			if (!paths.length) throw new Error("no fullPaths in routeTree.gen.ts");
			return paths;
		},
		ignore: {
			"/": "redirects to the library, or to onboarding before it is done",
			"/tabs/settings/device": "the web build redirects it to /tabs/settings",
			"/tabs/settings/desktop":
				"desktop app only: the web build redirects it to /tabs/settings (apps/desktop e2e covers it)",
			"/tabs/explore/web-novel-preview":
				"previews a serial fetched from its site; the capture has no outside network",
			"/tabs/social/blocked": NEEDS_ACCOUNT,
			"/tabs/social/buddy-reads": NEEDS_ACCOUNT,
			"/tabs/social/friends": NEEDS_ACCOUNT,
			"/tabs/social/inbox": NEEDS_ACCOUNT,
			"/tabs/settings/social/visibility": NEEDS_ACCOUNT,
			"/tabs/social/invite-link": NEEDS_ACCOUNT,
			"/tabs/social/buddy-read/$id": NEEDS_ACCOUNT,
			"/tabs/social/buddy-read-discussion/$id": NEEDS_ACCOUNT,
			"/tabs/social/invite/$token": "needs an invite the sync server issued",
			"/tabs/library/storage":
				"browses a saved S3/OPDS connection; the capture has no connection and no outside network (e2e/storage-location-watch.spec.ts covers it against a mock S3)",
			"/tabs/social/profile/$userId": NEEDS_ACCOUNT,
		},
	},
});
