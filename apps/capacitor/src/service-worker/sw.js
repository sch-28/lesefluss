// The web build's service worker. The build prepends `self.__LESEFLUSS_PRECACHE`
// (see vite.config.ts) with the shell's files and a revision per file.
// Only precached files, files under a `lazy` prefix and app navigations are
// answered here; every other request, the server API above all, goes to the
// network untouched.

const { version, base, files, lazy } = self.__LESEFLUSS_PRECACHE;
const CACHE_PREFIX = "lesefluss-shell-";
const CACHE = `${CACHE_PREFIX}${version}`;
// Files fetched on first use and kept across deploys while their prefix stays.
const LAZY_CACHE = "lesefluss-lazy";
const LAZY = lazy.map((prefix) => new URL(prefix, self.location.origin).href);
const isLazy = (href) => LAZY.some((prefix) => href.startsWith(prefix));
const SHELL = new URL(`${base}index.html`, self.location.origin).href;
const revisions = new Map(
	files.map(([path, rev]) => [new URL(path, self.location.origin).href, rev]),
);
const FILE_PATH = /\/[^/]+\.[a-z0-9]+$/i;

const cacheKey = (href) => `${href}?__rev=${revisions.get(href)}`;

/** A redirected response cannot answer a navigation, so it is stored as a plain one. */
function storable(response) {
	if (!response.redirected) return response;
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers: response.headers,
	});
}

async function precacheOne(cache, href) {
	const key = cacheKey(href);
	const kept = await caches.match(key);
	if (kept) return cache.put(key, kept);
	const response = await fetch(href, { cache: "no-cache", credentials: "same-origin" });
	if (!response.ok) throw new Error(`precache ${href}: ${response.status}`);
	// An HTML page under a script or style name would run as that file in the next start.
	const type = response.headers.get("content-type") ?? "";
	if (href !== SHELL && type.includes("text/html")) throw new Error(`precache ${href}: HTML`);
	return cache.put(key, storable(response));
}

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(CACHE)
			.then((cache) => Promise.all([...revisions.keys()].map((href) => precacheOne(cache, href)))),
	);
});

async function dropStaleLazyFiles() {
	if (!(await caches.has(LAZY_CACHE))) return;
	const cache = await caches.open(LAZY_CACHE);
	const stale = (await cache.keys()).filter((request) => !isLazy(request.url));
	await Promise.all(stale.map((request) => cache.delete(request)));
}

self.addEventListener("activate", (event) => {
	event.waitUntil(
		Promise.all([
			caches
				.keys()
				.then((names) =>
					Promise.all(
						names
							.filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE)
							.map((name) => caches.delete(name)),
					),
				),
			dropStaleLazyFiles(),
		]),
	);
});

self.addEventListener("message", (event) => {
	if (event.data?.type === "SKIP_WAITING") self.skipWaiting();
});

async function fromCache(href, request) {
	const cache = await caches.open(CACHE);
	return (await cache.match(cacheKey(href))) ?? fetch(request);
}

async function fromLazyCache(href, request) {
	const cache = await caches.open(LAZY_CACHE);
	const kept = await cache.match(href);
	if (kept) return kept;
	const response = await fetch(request);
	const type = response.headers.get("content-type") ?? "";
	if (response.ok && !type.includes("text/html")) await cache.put(href, response.clone());
	return response;
}

// The manifest's share_target posts here; the app takes the files from SHARE_CACHE
// on start (services/book-import/sources/web-share.ts names the same cache).
const SHARE_TARGET = new URL(`${base}share-target`, self.location.origin).href;
const SHARE_CACHE = "lesefluss-share";
const MAX_SHARED_FILES = 20;

async function receiveShare(request) {
	try {
		const form = await request.formData();
		const files = form
			.getAll("files")
			.filter((file) => file instanceof File)
			.slice(0, MAX_SHARED_FILES);
		await caches.delete(SHARE_CACHE);
		const cache = await caches.open(SHARE_CACHE);
		await Promise.all(
			files.map((file, i) =>
				cache.put(
					`${SHARE_TARGET}/${i}`,
					new Response(file, {
						headers: {
							"content-type": "application/octet-stream",
							"x-file-name": encodeURIComponent(file.name),
							"x-file-type": encodeURIComponent(file.type),
						},
					}),
				),
			),
		);
	} catch {
		// A share that cannot be read still opens the app; there is nothing to import.
	}
	return Response.redirect(new URL(`${base}tabs/library`, self.location.origin).href, 303);
}

self.addEventListener("fetch", (event) => {
	const request = event.request;
	const url = new URL(request.url);
	if (request.method === "POST" && `${url.origin}${url.pathname}` === SHARE_TARGET) {
		event.respondWith(receiveShare(request));
		return;
	}
	if (request.method !== "GET") return;
	if (url.origin !== self.location.origin) return;
	const href = `${url.origin}${url.pathname}`;
	if (!url.search && revisions.has(href)) {
		event.respondWith(fromCache(href, request));
		return;
	}
	if (!url.search && isLazy(href)) {
		event.respondWith(fromLazyCache(href, request));
		return;
	}
	if (
		request.mode === "navigate" &&
		url.pathname.startsWith(base) &&
		!FILE_PATH.test(url.pathname)
	) {
		event.respondWith(fromCache(SHELL, request));
	}
});
