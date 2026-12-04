# Lesefluss Website

TanStack Start (React SSR) project website. Open-source project site - showcases the app and device, lets people download/build freely, and optionally create an account for cloud sync.

For project overview see `../AGENTS.md`.

## Tech Stack

- **TanStack Start** (React SSR) + TanStack Router (file-based)
- **TanStack Query** (`@tanstack/react-query`) - `QueryClientProvider` in `__root.tsx`, `staleTime: 0`; **TanStack Table** (`@tanstack/react-table`) - used on `/admin`
- **Drizzle ORM** + PostgreSQL (`drizzle-orm/node-postgres`)
- **Better Auth** v1.6.x - email+password, self-hosted, Drizzle adapter, `tanstackStartCookies` plugin
- **Deployment**: Docker on VPS via Coolify (Dockerfile-based)

## Development

```bash
pnpm install
pnpm dev      # dev server
pnpm build
```

## Routes

| Route | Status | Notes |
|-------|--------|-------|
| `/` | ✅ | Hero with live RSVP preview → App section → Features → Device section → Open source CTA |
| `/app/*` | ✅ | Embedded capacitor web build (SPA catch-all, see Web App Embed below) |
| `/download` | ✅ | Download buttons, feature grid, requirements |
| `/device` | ✅ | Hardware page: AMOLED vs ST7789 cards, parts list, build guide CTA |
| `/docs` | ✅ | Single-page docs with sidebar (Getting Started, Importing Books, ESP32 Build Guide, Connecting Device, Troubleshooting) |
| `/login` | ✅ | Sign-in / sign-up with Better Auth email+password (`noindex`) |
| `/privacy` | ✅ | Privacy policy |
| `/terms` | ✅ | Terms of Service |
| `/imprint` | ✅ | TMG §5 Impressum (postal address still TODO) |
| `/robots.txt` | ✅ | Server route in `routes/robots[.]txt.ts` |
| `/sitemap.xml` | ✅ | Server route in `routes/sitemap[.]xml.ts` - keep URL list in sync when adding public routes |
| `/diy` | ✅ | Redirects to `/device` |
| `/order` | ✅ | Redirects to `/device` |
| `/api/sync` | ✅ | GET (pull) + POST (push) - full-snapshot sync, requireAuth + CORS + rate-limited (30/min per user) |
| `/profile` | ✅ | Auth-gated reading activity: stats, book library, highlights with text snippets + notes. Header links to `/account`. |
| `/account` | ✅ | Auth-gated account settings: email display, change password, danger zone (clear cloud data, delete account). `noindex`. |
| `/admin` | ✅ | Admin-only (requires `ADMIN_EMAIL` env var match). Stats overview + paginated user/book tables with delete. `noindex`. |
| `/changelog` | ✅ | Public changelog - date-based entries, river timeline design. Data lives in `src/data/changelog.ts`. |
| `/feedback` | ✅ | Public feedback form for suggestions, bug reports, questions. Posts to `/api/feedback` and emails `feedback@lesefluss.app`. |
| `/api/feedback` | ✅ | POST feedback endpoint with validation, honeypot, and IP rate limiting. |

## routeTree.gen.ts

`src/routeTree.gen.ts` is **auto-generated** by the TanStack Router vite plugin. Never edit it manually - it is overwritten on every dev server start. Add/rename/delete route files only.

## Database Schema (Postgres)

Mirrors the capacitor app's SQLite schema. One account → many devices, each device has its own copy of the data. Sync merges by `updated_at` (last-write-wins).

```
users              - Better Auth managed
accounts           - Better Auth managed
sessions           - Better Auth managed

sync_books         - mirrors capacitor `books` (user_id, book_id, title, author, file_size, word_count, position, content, cover_image, chapters, updated_at)
sync_settings      - mirrors capacitor `settings` (user_id) - columns driven by SYNCED_SETTING_KEYS in core
sync_highlights    - mirrors capacitor `highlights` (user_id, highlight_id, text - extracted snippet stored at highlight-creation time)
```

Books store full plain text content, base64 cover image, and chapters JSON server-side for cross-device restore. Content is fixed per (content origin, `content_rev`) past the first revision; a push never replaces it with a lower revision. Clients list what they can read in `X-Sync-Capabilities`; the pull withholds books (and their rows) needing a capability the client lacks (`src/lib/sync-capability-gate.ts`).

## Auth (`src/lib/auth.ts`)

Better Auth wired at `src/routes/api/auth/$.ts` (catch-all handler). Client-side hooks in `src/lib/auth-client.ts`. Environment variables needed: `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`.

Native sign-in: `/auth/mobile-callback` hands a single-use code to the App Link `<site origin>/auth/app-callback#code=…&state=…` (LESE-272; the fallback page `routes/auth/app-callback.tsx` runs without analytics, see docs/deep-links.md), which the app redeems with its PKCE verifier at `/api/auth/mobile-handoff/exchange` (`src/lib/mobile-handoff.ts`, `src/lib/mobile-deep-link.ts`). It hands over at once only when the app's Custom Tab opened the page (`Sec-Fetch-Site: none`), or after the login or OAuth detour of a flow that Custom Tab marked with the `__Host-lesefluss_mobile_flow` cookie; any other arrival, `/login?redirect=` included, gets a confirm tap (a POST server fn) first. The released 2.2 app sends no challenge and still gets a session token of its own on `lesefluss://auth-callback` until `LESEFLUSS_LEGACY_MOBILE_TOKEN=off` (LESE-249). With `?app=dev` to the dev build's `lesefluss-dev://auth-callback`, but only when the server sets `LESEFLUSS_ALLOW_DEV_APP=true` (staging; unset in production, where `app=dev` is refused). See `src/lib/mobile-callback.ts` and agents/capacitor.md "Dev Build".

Trusted origins and CORS allowed origins share a single list in `src/lib/allowed-origins.ts`. Production origin is `https://lesefluss.app`. Dev origins (`http://localhost`, `http://localhost:3001`) are only included when `NODE_ENV !== "production"`.

Rate limiting: Better Auth's built-in limiter is enabled (10 req/min, memory storage). It and the app's own `getClientKey` (`src/lib/rate-limit.ts`) key on the client address from `src/lib/client-address.ts`: the entry the deployment's own proxy appended to `x-forwarded-for` (rightmost by default; earlier entries are client-set). The server entry (`src/server.ts`) puts that address into `x-lesefluss-client-address` for better-auth and drops any copy the client sent. That address only holds while the app port is reachable through the proxy alone. Without a trusted address (a header misconfiguration; both limiters log it) better-auth would count every client in one bucket per path: `src/lib/auth-rate-rules.ts` widens that bucket 20x, and email sign-in skips it for a limit per account (10 per 15 min) and a global ceiling (300 per min). `getClientKey` then returns one shared `unknown` key, unwidened.

CSRF: server functions are checked by `createCsrfMiddleware` in `src/start.ts`; besides the request's own origin it accepts the public origin from `BETTER_AUTH_URL` (plus the dev origins outside production), since the proxy hands the app an http URL.

## Security & SEO

- **Response headers** - set globally via Nitro `routeRules` in `vite.config.ts`: HSTS, X-Frame-Options DENY, X-Content-Type-Options, Referrer-Policy, Permissions-Policy, and a pragmatic CSP (`'unsafe-inline'` for script/style, external origins derived from `GOATCOUNTER_URL` / `BETTER_AUTH_URL` env vars).
- **Rate limiting** - `/api/sync` uses `src/lib/rate-limit.ts` (in-memory token bucket, 30/min per user; single-instance VPS, resets on restart). Body size cap is enforced at the reverse proxy, not in Node.
- **Content quota** - `src/lib/content-quota.ts`: per-account cap (default 500 MB, env `SYNC_CONTENT_QUOTA_BYTES`) on the server-measured `octet_length` of content + cover + chapters + link ranges across live `sync_books` rows, plus the revision maps of the account's own origins (`file_size` is client-supplied and ignored). Enforced on sync push (over-quota books are stored without content, rest of the push commits, response is 413 listing `rejectedContentBookIds` plus `rejectedContentBytes`, each book's growth in bytes, so the client re-offers a book only once that much is free, plus `stamps` when the push was clamped), article import (413) and share/buddy-read copies (counts against the recipient; refused with `quota_exceeded` 413). A per-user advisory lock serialises the check. `GET /api/sync` returns `contentQuota`.
- **Synced book images** - `src/lib/blobs/`: content-addressed images in the object store behind `/api/sync/blobs/prepare`, `/finalize` and `/$sha256`. The client PUTs to a presigned URL into a staging key; finalize reads it back capped at 1 MiB and checks the sha256, the length and the sniffed type (jpeg, png, webp, gif only, never SVG) before storing it. Read access needs a live book of the account whose markup places the hash and a holder row for the account or that book's origin, so a hash is no key to another user's image. Reads are presigned GETs with `attachment` disposition and the measured type. Images count against the content quota once per account, share copies included. Images an account uploaded keep counting while no live book can read them, until the sweep removes them. An upload row stays (closed) until every PUT URL signed for it has expired, so the sweep also removes a staging object written after finalize. An hourly sweep drops stale uploads and images no live book can read for 24 h. The /app CSP allows exactly the configured bucket's origin (`storageOrigin` from `src/lib/storage/s3-config.ts`, read at build) in connect-src for the presigned PUT and GET.
- **Synced original files** - `src/lib/originals/`: a page book's original file (PDF, EPUB) per account in the object store under `originals/<userId>/<sha256>`, never shared between accounts, behind `/api/sync/originals/reserve`, `/parts`, `/complete` and `/download`. Reserve names the account's own live book and its `sourceSha256`, the size and the SHA-256 of every 8 MiB part; under `lockContentQuota` it writes a pending `sync_original_files` row that counts in `contentUsage` until it expires (1 h, renewed by every `parts` call), or answers 413 `{needed, free, quota}` before the store is touched. At most 4 open reservations per account. `parts` signs up to 8 part PUT URLs at a time, each bound to its part's length and `x-amz-checksum-sha256`, so the store refuses other bytes. Complete checks what the store measured (every part's size and checksum, then the object's size and composite checksum) against the reservation; the bytes never pass through the server, and a mismatch deletes the upload. No transaction or quota lock is held while the store is called; a complete claims its row (`completing_since`) so a second one answers 409, and a retry after a lost answer keeps the object the store already finished. With one part the part hash is the fingerprint; with more, the server checks only the parts, so the downloading device hashes the file against `sha256` (264.5). With `S3_CHECKSUMS=server` (the default for `S3_*`), or when the store reports no checksums, parts carry no checksum header (or it is not checked) and complete streams the object once (`hashParts`) and compares every part's SHA-256 with the reservation instead (LESE-353). Download is a presigned GET, `application/octet-stream` as an attachment, 15 min, for the owner's live book only. A file counts in `contentUsage` and lists only while a live book of the account has its fingerprint (`isReferenced`), so a tombstone, Clear cloud data or an account delete frees its space at once; a merged-away copy shares the kept book's fingerprint and keeps the file. This differs on purpose from book images, which count until the sweep removes them: the bucket can hold more than the quota while the store refuses deletes, bounded by the sweep's retries. After those paths commit, `releaseUnreferencedOriginalsOf` starts removing the unreferenced rows' objects without making the request wait; a removal claims its row (`removing_since`, so a reserve of that file answers 409 meanwhile), calls the store with no transaction open, and deletes the row only once the store confirms. `/list` (GET) gives Cloud storage the account's ready files with a live book's title, largest first, and `contentUsage`'s numbers, never a key or URL; the app keeps the last list so the section opens at its height. `/remove` (POST `{sha256}`, by fingerprint, POST because CORS allows no DELETE) is Stop syncing, removing the server copy and nothing else; 404 means already gone. The server keeps no opt-out mark, so the server row is the "synced" truth: a device never re-reserves a file the user did not ask to sync (264.4 derives its switch from the row). A 15-minute sweep (`originals/sweep.ts`) drops expired reservations, aborts their uploads and removes any object left at their key, then retries every unreferenced file (admin series deletes and takedowns rely on it). Bucket CORS (`apps/web/s3-cors.json`, `r2-cors.json` for wrangler) must allow the checksum header.
- **Meta + canonical** - `src/utils/seo.ts` exports `seo({ title, description, path })` returning `{ meta, links }`. Each public route spreads this. The root intentionally calls `seo()` without `path` so no canonical is emitted; each child route emits its own.
- **Structured data** - `src/utils/structured-data.ts` provides `WebSite`, `Organization`, `SoftwareApplication`, and `faqPageSchema()` helpers. Root injects WebSite+Organization site-wide; `/` adds SoftwareApplication; `/docs` adds FAQPage from troubleshooting items.
- **Verification scaffolding** - `buildVerificationMeta()` in `seo.ts` emits Google/Bing site-verification meta when `GOOGLE_SITE_VERIFICATION` / `BING_SITE_VERIFICATION` env vars are set.
- **Legal pages** - privacy, terms, imprint share `src/components/legal-page.tsx` shell.
- **OG image** - `public/og.png` (1200×630, split layout with Lesefluss wordmark + device render).
- **`/app/*` is `noindex`** - injected at both runtime (`src/lib/spa-html.ts`) and build time (`scripts/build-capacitor-embed.sh` patches `public/app/index.html`).

## Sync Architecture

Simple full-snapshot sync first. Delta sync can come later.

**Flow:**
1. User logs in → session token stored through the app's `services/secure-store` (OS keyring on the desktop, Preferences on Android)
2. On app open: `GET /api/sync` → merge into local DB (server wins if `updated_at` newer). The answer carries `serverTime`, from which the client keeps its clock offset for the stamps it writes (a body field: `Date` is not CORS-readable for the native app)
3. On any local write: debounced `POST /api/sync` with updated rows. The server clamps book and settings stamps to its own clock; when it clamped any, it answers 200 with them (`SyncPushStamps`, else 204) and the client lowers its own stamps to them

**Conflict resolution:** last-write-wins by `updated_at` for all entities. Deletions are `deleted` tombstones (books, series, highlights, glossary entries, goals, reading sessions).

## Web App Embed

The capacitor app is built as a static SPA and served under `/app/*`. This gives the website the full app experience (library, reader, RSVP, highlights) without duplicating UI code.

**Build:** `pnpm build:app` (runs `scripts/build-capacitor-embed.sh`) - builds capacitor with `WEB_BUILD=1 VITE_SYNC_URL="" VITE_WEB_BUILD=true`, copies output to `public/app/`.

**SPA fallback:** `src/routes/app/$.ts` and `src/routes/app/index.ts` serve the capacitor `index.html` for all `/app/*` paths. Static assets (JS, CSS, WASM) in `public/app/assets/` are served directly by Nitro. Any missing file path under `/app/` (`src/lib/app-file-path.ts`) is a 404, never the shell: a tab still on the previous build must see the import fail, so `src/lib/stale-chunk-reload.ts` in the capacitor app can reload it, and the service worker must never cache HTML under a file name.

**Installable app (PWA):** the web build emits `/app/manifest.webmanifest` (scope `/`, start `/app/`), which every website page links, and `/app/sw.js`, served `cache-control: no-cache` (`vite.config.ts` route rule). The worker keeps the built shell in the browser for offline starts and never answers `/api` or other server calls. A new deploy waits in the worker until the user taps Reload on the app's update bar, so a deploy is not live for an open tab right away. To roll back a broken worker, deploy a `sw.js` that unregisters itself.

**Auth:** Same-domain cookie auth - user logs in on `/login`, the capacitor app detects the session via `/api/auth/get-session` and syncs automatically. No second login needed.

**Web adaptations in capacitor app:**
- `VITE_WEB_BUILD` env var enables: router basename `/app`, cookie auth (no Bearer token), WASM path `/app/assets`
- BLE/device UI hidden via `Capacitor.getPlatform() === "web"` checks
- File import uses HTML5 `<input type="file">` instead of native FilePicker
- `public/app/` is gitignored (build artifact)

## Open Todo

### Phase 3 - Sync ✅
- [x] `GET /api/sync` + `POST /api/sync` endpoints
- [x] Capacitor app sync service + `@capacitor/preferences` for session token
- [x] Login/account screen in capacitor app (optional, dismissible)
- [x] Sync indicator in capacitor UI (last synced timestamp)
- [x] Web app embed - capacitor SPA at `/app/*` with cookie auth

### Changelog

When shipping a notable feature, add an entry to `src/data/changelog.ts`. Each entry has a `date` (ISO), `title`, `tags` (`"App" | "ESP32" | "Website"`), and `changes` (string array). Group related commits into one entry rather than one entry per commit. The page at `/changelog` renders this file automatically - no other changes needed.

### Phase 4 - Polish
- [x] `/profile` page (stats, library, highlights)
- [x] `/account` page (change password, danger zone)
- [ ] Full docs (wiring diagrams, screenshots)
- [x] Replace Ko-fi placeholder in `/device` with real URL
- [ ] Replace disabled Play Store badge in `/download` with real URL once published
- [x] Open Graph images, SEO pass (robots.txt, sitemap.xml, JSON-LD, canonical, per-route meta)
- [x] Security headers (CSP, HSTS, etc.) + rate limiting on auth + sync
- [x] Legal pages (Privacy, Terms, Imprint - address TODO)
- [ ] Transactional email provider for Better Auth verification emails (Resend / Postmark)
- [ ] MDX migration for `/docs` if content grows significantly
- [x] Desktop sidebar nav for `/app` (brand link, Library/Settings nav)
- [x] Desktop UI polish for `/app` (wider layouts, keyboard shortcuts)

## Deployment

Deployed on Coolify at `lesefluss.app` using the repo's `apps/web/Dockerfile`. The Dockerfile builds both the capacitor web embed and the TanStack Start app in a multi-stage build. The entrypoint script (`scripts/entrypoint.sh`) runs `drizzle-kit migrate` on startup to apply the migrations in `drizzle/` to Postgres.

Environment variables (set in Coolify): `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `ADMIN_EMAIL` (unlocks `/admin` for that account). Client address for rate limits: `LESEFLUSS_CLIENT_IP_HEADER` (default `x-forwarded-for`; `cf-connecting-ip` only when Cloudflare is the only way in) and `LESEFLUSS_TRUSTED_PROXY_HOPS` (default 1: the entry the nearest proxy appended; 2 when one more trusted proxy sits in front). Synced book images and original files live in one S3 bucket (Hetzner Object Storage, LESE-353), configured in `src/lib/storage/s3-config.ts`: `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, optional `S3_ADDRESSING` (`virtual` default, `path`) and `S3_CHECKSUMS` (`server` default, `sha256` for a store that checks part checksums, such as AWS or R2). `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ADDRESSING` are Docker build args too, for the CSP (`storageOriginFromEnv`, no keys). The older `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` are read while no `S3_*` is set. Without a complete config the server starts and the store routes answer 503 `blob_store_not_configured`; books still sync, without their figures. `scripts/s3-probe.mjs` checks a bucket (see the exit checklist). The bucket is private: every access is a presigned URL. The catalog does not use it.

## Landing Page Components

- **`src/components/rsvp-preview.tsx`** - live animated RSVP word display (Hemingway sample text at 300 WPM, ORP highlighting). Used in the hero section.
- **`src/components/hero-rsvp.tsx`** - hero section wrapper combining the RSVP preview with headline text.
- **`src/components/feature-card.tsx`** - reusable card for the features grid.

## Open Questions

- **Donation platform**: Ko-fi vs GitHub Sponsors vs custom - placeholder in `/device` ready
- **Play Store**: needs publish decision before `/download` badge goes live
