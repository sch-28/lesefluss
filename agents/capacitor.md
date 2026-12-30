# Lesefluss Capacitor Companion App

Ionic React mobile app (iOS/Android/Web) for the ESP32 Lesefluss reader. Manages books, syncs settings via BLE, and provides a software RSVP reader. Also runs as an embedded web app inside the TanStack Start website at `/app`.

For project overview, roadmap, and shared settings see `../AGENTS.md`.

## Tech Stack

- **Ionic React** + Capacitor 8
- **Drizzle ORM** + `@capacitor-community/sqlite` via `sqlite-proxy` adapter
- **`@tanstack/react-query`** v5 for data fetching / caching
- **`@capacitor-community/bluetooth-le`** for BLE
- **Vite** + TypeScript
- Monochrome Ionic theme

## Development

```bash
pnpm install
pnpm start          # Vite dev server, hot reload at http://localhost:3001
pnpm check-types    # Type checking and unit tests
pnpm build          # Production build (native)
```

## Dev Build (beside the release app)

`pnpm build:dev-app --server <sync server URL> [--install]` (`scripts/build-dev-app.mjs`, LESE-134.9) builds an Android debug APK that installs next to the release app instead of replacing it:

- Application id `app.lesefluss.dev`, name "Lesefluss Dev", dark-blue launcher background (`android/app/src/dev/res`, added to the debug source set only with the Gradle property `-PleseflussDev`). Its own data, file provider authorities and share-sheet entry.
- Sign-in returns on its own scheme `lesefluss-dev://auth-callback`, registered only in `android/app/src/dev/AndroidManifest.xml` (which replaces `src/debug`'s manifest under `-PleseflussDev`). The release app has no custom scheme: it returns through the App Link `https://lesefluss.app/auth/app-callback` (LESE-272, docs/deep-links.md), and `authCallbackParams` in `services/app-variant.ts` refuses `lesefluss://`. The installed application id, not the bundle marker, decides whether the app opens `/auth/mobile-callback?app=dev`, so a bundle packed by the other Gradle variant still gets its token back, which the server honours only with `LESEFLUSS_ALLOW_DEV_APP=true` (see agents/web.md); without it the page says the server does not sign in this build.
- The sync server is the required `--server` flag, passed as `VITE_SYNC_URL` over whatever the env files name (Vite lets process env win); the script never reads or writes an env file.
- The web build carries the marker `VITE_APP_VARIANT=dev` (`isDevBuild()`). `google-services.json` has no Firebase client for the dev id: Gradle skips `processDebugGoogleServices` so the build passes, and `services/push` turns push off for the marker.
- Release builds never see any of it: the release build type ignores `-PleseflussDev`, and `build:apk` / `build:aab` rebuild the web app without the marker. The script leaves the dev bundle in `dist/` and the synced Android assets, so any native build that skips the web build (Android Studio Run, `cap run`, a bare `./gradlew`) packs it under the release id (push off, staging server); run `pnpm run sync` first. Use `-PleseflussDev` only through `build:dev-app`: over a release bundle it leaves push on without a Firebase config.
- The dev app does not receive invite App Links: `https://lesefluss.app/invite/` only verifies for the release package in assetlinks, so the release app or the browser opens them.

## Web Embed Build

The app can be built for embedding inside the website at `/app`:

```bash
WEB_BUILD=1 VITE_SYNC_URL="" VITE_WEB_BUILD=true pnpm build
# Or from the web app: pnpm build:app
```

**`VITE_WEB_BUILD=true`** enables:
- Vite `base: "/app/"` - all asset paths prefixed
- React Router basename `/app` - client routes become `/app/tabs/library` etc.
- Cookie-based auth instead of Bearer token (same-domain session)
- WASM path set to `/app/assets` for the jeep-sqlite fallback
- BLE/device UI hidden, file import uses HTML5 File API
- With `WEB_BUILD`, two vite plugins in `vite.config.ts` emit the app manifest and `sw.js` (the template `src/service-worker/sw.js` plus the precache list of the built files with their sha256 revisions; the ambience loops and pdf.js are cached on first use instead); `services/app-update` registers the worker and drives the update bar. The Android build has neither.

Platform detection: `Capacitor.getPlatform() === "web"` (used throughout for BLE guards, UI hiding). Web build detection: `import.meta.env.VITE_WEB_BUILD === "true"` (used for auth and sync differences). The desktop app (`apps/desktop`, LESE-126) runs the plain build (no `WEB_BUILD`; `DESKTOP_BUILD=1` only marks the boot script) in an Electron window, where `Capacitor.getPlatform()` is also "web": `IS_DESKTOP` in `utils/platform.ts` tells it apart by the preload's bridge object, and `services/desktop` is the only way to the shell. Its database is `userData/lesefluss.db`, a SQLite file in a worker of the main process (`apps/desktop/src/main/sqlite-host.ts`, LESE-126.2) behind the `desktop` DbDriver; no tab ownership there. `apps/desktop`'s tests run `src/services/db/__tests__` through that host (`LESEFLUSS_TEST_DB_HOST`).

On the web, the SQLite database lives on OPFS: SQLite WASM with the `opfs-sahpool` VFS in a module worker (`services/db/driver/web/`), pool directory `/lesefluss/sahpool`. The first start moves an old jeep-sqlite store from IndexedDB over (confirm-then-delete; the `opfs-active` marker under `/lesefluss` says OPFS is the store), and a browser without OPFS or a failed move runs on the legacy store: jeep-sqlite in IndexedDB, which rewrites the whole entry after every write. `patches/jeep-sqlite@2.8.0.patch` makes that rewrite a single put: unpatched, it deleted the entry first, so leaving the page mid-save lost the whole local database (TASK-175.6). Keep the patch while the legacy store exists; `e2e-app/local-store-unload.spec.ts` guards it.

## E2E tests

- **`pnpm e2e`** (`playwright.config.ts`, `e2e/`): the dev server at `/`, no backend. It leaves `e2e/position` out: their timed rests flake under parallel workers. It also leaves out the renderer performance specs and the framed specs (`FRAMED_SPECS` in `scripts/gate-specs.mjs`: pages whose frames the test issues through BeginFrameControl, which headless Chromium wedges under CPU contention, LESE-243); `E2E_FRAMED=1` (and `E2E_LOWFPS`, for `pnpm e2e:lowfps`) opts the framed specs back in. A wedged frame closes the page after 15 s. It and `pnpm e2e:lowfps` run in their own network namespace with no way out (`scripts/e2e-isolated.sh`; it says so on stderr when it falls back to the host), so a host network change cannot abort module loads and no test can reach the internet. `pnpm exec playwright test` and `pnpm e2e:ui` run on the host, where `E2E_PORT` and `E2E_REUSE` matter.
- **`pnpm e2e:position`** (`playwright.position.config.ts`, `e2e/position/`): the position harness on one worker, 1 fps tests included, with one retry that framed-page allows only after a frame stall (so does `pnpm e2e:lowfps`, on one worker); one spec with `pnpm exec playwright test -c playwright.position.config.ts <spec>`.
- **`pnpm e2e:app`** (`playwright.app.config.ts`, `e2e-app/`): the web build as users get it at `/app`, against the production `apps/web` server on port 3418, reached through a proxy on 3417 that sets a fresh `x-forwarded-for` on every request the way the deployment's proxy does.
- **`pnpm e2e:perf`** (`playwright.perf.config.ts`, `e2e/perf/`): reader render cost, a baseline production build against `dist/`, both served by `vite preview` (ports 3511/3512) and alternated. `scripts/perf-baseline.sh [ref]` builds the baseline into `.perf/` (the working tree with the reader's render-path files taken from `ref`); `node e2e/perf/compare.mjs` prints the medians.
  - `e2e-app/support/serve.mjs` does the setup. It creates a throwaway Postgres database (`lesefluss_e2e_app_<timestamp>`), runs `drizzle-kit migrate` and seeds verified test accounts (`e2e-app/support/users.mjs`). It then builds the embed and the website the way the Dockerfile does and runs `.output/server/index.mjs`. The database is dropped once the server stops, and leftovers from killed runs are dropped at the next start.
  - The `setup` project signs every account in through the real `/login` page, saves the cookie sessions in `e2e-app/.auth/` and seeds friendships and a buddy read over the HTTP API.
  - **Needs:** a local Postgres, taken from `E2E_APP_PG_URL` or the server in `apps/web/.env`'s `DATABASE_URL`; only a new database on it is touched.
  - **`E2E_APP_REUSE_BUILD=1`** skips the build (about 15 s) when `apps/web/.output` and `public/app` exist. Only use it when nothing under `apps/` changed.
  - **Covers:**
    - the selection toolbar (margin click, resize);
    - signing in from onboarding and returning to `/app`;
    - an invite link redeemed through the web app;
    - the live board dropping a closed tab;
    - the website's activity toggles;
    - `/app` assets loading without 404s;
    - the local database surviving an unload mid-save;
    - a tab on the previous build recovering from a deleted chunk with one reload (`stale-chunk.spec.ts`);
    - the local database on every engine (`db-browsers.spec.ts`): it opens, saves and reads back after a reload, on the store each engine must use.
  - **Browser matrix:** `db-browsers.spec.ts` also runs in the `firefox` project (`pnpm exec playwright install firefox` once) and, on request, in `webkit`.
    - Playwright's WebKit build has no `navigator.storage`, so it covers the no-OPFS fallback (the legacy store); OPFS on Safari is checked on a real iPhone (LESE-20.6).
    - **`pnpm e2e:app:webkit`** (`scripts/e2e-app-webkit.sh`) runs the `webkit` project where the host can't launch WebKit (missing Ubuntu libraries): it starts Playwright's run-server in the official image matching `@playwright/test`, with the repo mounted read-only and `--network host`, and points the project at it through `E2E_WEBKIT_WS`. The image is pulled once: `docker pull mcr.microsoft.com/playwright:v1.60.0-noble` (keep the tag in step with `@playwright/test`). Extra arguments go to `playwright test`, e.g. `pnpm e2e:app:webkit db-browsers`. `E2E_WEBKIT=1` instead launches a locally installed WebKit.
  - Not wired into CI. That would need a Postgres service container and `E2E_APP_PG_URL` pointing at it, plus `pnpm exec playwright install chromium firefox`.
- **`pnpm gate:release`** (`scripts/release-gate.mjs`): the pre-release gate, run before every release (`scripts/release.sh` prints it among the next steps). One part after another, each under its own timeout: the controller case matrix (`src/reader/position`), the position harness (`pnpm e2e:position`), the renderer performance specs at 1x and 4x CPU throttle (`e2e/renderer-{open,scroll-fling,decorations,page-turn,scroll-font}.spec.ts`), the format fidelity suite (the `book-import` vitest fixtures and `e2e/format-fidelity.spec.ts`), the framed specs on one worker with one stall-only retry, `pnpm e2e` and `pnpm e2e:app` (needs its Postgres). It ends with one line per part and exits 1 on any red part.
  - The renderer specs record each metric with `measured()` (`e2e/release-gate/metrics.ts`); the gate judges every recorded value against `e2e/release-gate/thresholds.json` (the LESE-80.1 budgets, the only place they live) and prints each miss with the measured value and the threshold, a metric no spec recorded included.
  - Memory: nothing runs in parallel, and after each part, on a timeout and on Ctrl-C, a closed terminal or a kill the gate kills every process the part started, detached dev servers and test workers included. Run nothing else heavy beside it. It takes over an hour; the round gate (`.fluss/project.yaml`) stays without e2e.
- **`pnpm e2e:dbscale`** (`e2e/db-scale.spec.ts`, tag `@dbscale`, skipped by `pnpm e2e`): renderer memory and position-save time with one book and with ~200 MB of stored images, on the OPFS store and on the legacy store. It prints one `db-scale {...}` line per store and asserts no timings; the numbers from LESE-121.6 are on that ticket.

## File Structure

```
src/
  pages/
    library/
      index.tsx           # Book grid, import FAB, long-press → action sheet, transfer progress modal
      book-card.tsx        # Individual book card (short tap → reader, long press → action sheet)
      transfer-modal/
    reader/               # Pieces the reader (src/reader/) shares: RSVP, read aloud, sessions, sheets
      reader-announcer.tsx    # The reader's one polite live region (announce())
      selection-toolbar.tsx   # Floating two-step toolbar for selections and highlights (actions → colours/note/delete)
      toolbar-position.ts     # Pure toolbar placement: above the selection, else below, else pinned; clamped to screen
      browse-detector.ts      # Pure detectors: too-fast scroll enters browse mode, resumed reading leaves it
      annotations-sheet.tsx   # Contents, highlights and glossary tabs; tap to jump
    settings.tsx          # Settings hub - links to RSVP, Appearance, Device, Cloud Sync sub-pages, feedback
    settings/
      rsvp.tsx              # RSVP speed settings (uses useAutoSaveSettings)
      appearance.tsx        # Theme, font, reading time settings (uses useAutoSaveSettings)
      device.tsx            # ESP32 BLE connection, sync to/from device
      sync.tsx              # Cloud sync - sign in/up, sync now, sign out
  reader/                 # The reader: model, dom, layouts, position, input, decorations, overlays, pages, shell (see Book Reader)
  components/
    desktop-sidebar.tsx    # Desktop/web sidebar nav (brand, Library, Settings links)
  hooks/
    use-auto-save-settings.ts  # Optimistic settings updates with debounced DB writes (replaces useSettingsDraft)
    use-appearance-settings.ts # Reader appearance settings hook
  contexts/
    DatabaseContext.tsx     # Drizzle DB provider
    BLEContext.tsx          # App-wide BLE connection state + onConnected hook
    BookSyncContext.tsx     # Active-book tracking, position sync, book transfer
    SyncContext.tsx         # Cloud sync state - login, pull/push on mount/resume
  ble/
    index.ts                # Public surface - exports `ble`, `bleClient`, types
    types.ts                # BLEConnectionState, BLEResult, BLE_CONNECTION_TIMEOUT_MS
    client.ts               # BLEClient class (scan/connect/disconnect), `bleClient` singleton
    characteristics/
      index.ts              # `ble` object - single import for all characteristic ops
      settings.ts           # ble.readSettings(), ble.writeSettings() - mapping driven by ESP32_SETTING_KEYS in core
      position.ts           # ble.readPosition(), ble.writePosition()
      transfer.ts           # ble.transferBook() - START/CHUNK/END state machine
      storage.ts            # ble.readStorage() - flash storage info + stored book {free_bytes, total_bytes, book_hash, title?}
    utils/
      encoding.ts           # dataViewToString, stringToDataView, chunkString
  services/
    query-client.ts         # Singleton QueryClient (used by App.tsx + non-React callers)
    book-import/            # Capacitor import wrapper: file/clipboard/share sources + SQLite/filesystem commit
    sync/
      auth-client.ts          # Better Auth client configured with VITE_SYNC_URL
      index.ts                # pullSync, pushSync, scheduleSyncPush, signIn/signUp/signOut, token mgmt
    db/
      index.ts              # Barrel - initDb(), db, resetAppData()
      adapter.ts            # Drizzle sqlite-proxy adapter + sanitizeParams
      migrations.ts         # Migration runner (reads drizzle/ journal + SQL files)
      driver/               # DbDriver: native plugin, OPFS worker (web), legacy jeep-sqlite fallback, desktop (main-process SQLite)
      schema.ts             # Drizzle table definitions
      queries/              # Raw async query functions (import as `queries` object)
        highlights.ts       # getHighlightsByBook, getAllHighlights, addHighlight, updateHighlight, deleteHighlight, deleteHighlightsByBook
      hooks/                # react-query wrappers (import as `queryHooks` object)
        query-keys.ts       # Centralised key factory (bookKeys, settingsKeys) - bookKeys.highlights(id)
        use-books.ts        # useBooks, useBook, useBookContent, useImportBook, useDeleteBook
        use-highlights.ts   # useHighlights, useAddHighlight, useUpdateHighlight, useDeleteHighlight
        use-settings.ts     # useSettings, useSaveSettings
        index.ts            # Barrel - exports `queryHooks` object + key factories
  utils/
    log.ts                  # Structured logger - use instead of console.* everywhere
drizzle/                    # Hand-written SQL migrations
```

## Logging (`src/utils/log.ts`)

All logging in the app must go through `log` - never use `console.*` directly.

```ts
import { log } from "../utils/log";

log("ble", "connected:", deviceId);           // → [Lesefluss][ble] connected: <id>
log.warn("booksync", "position mismatch");    // → [Lesefluss][booksync] position mismatch
log.error("db", "migration failed:", err);    // → [Lesefluss][db] migration failed: ...
```

The `[Lesefluss]` prefix makes it trivial to grep logcat output. The `pnpm android` script already filters logcat to `Capacitor/Console` - all `log()` output lands there.

## Database (`src/db/schema.ts`)

Drizzle ORM with typed queries. Core tables:

| Table | Purpose |
|-------|---------|
| `devices` | BLE device history (name, id, last connected) |
| `settings` | ESP32 settings with defaults |
| `books` | Metadata only (text id = 8-char hex PK, title, author, format, path, size, position, isActive, timestamps) |
| `book_content` | Large data separate (content text, cover image base64, chapters JSON, link ranges JSON, image anchors JSON, serialized word index) |
| `book_images` | Body images of a book (EPUB only): one row per distinct image file, keyed `(book_id, key)` with mime, pixel width/height, `is_line_art`, base64 `data`. Device-local, never synced (sha256-keyed `book_blobs` images of a synced book do sync, through `services/sync/blobs.ts`). |
| `highlights` | Per-book text highlights - startOffset, endOffset (UTF-8 byte, word-start), color, note, timestamps |

- `DatabaseProvider` context wraps the app (`src/contexts/DatabaseContext.tsx`)
- Incremental hand-written SQL migrations in `drizzle/` (e.g. `0013_app_font_size.sql`), each registered in `drizzle/meta/_journal.json`. The runner in `src/services/db/migrations.ts` applies any unapplied entries on app start. To add one: write the SQL file with the next zero-padded index, append a journal entry with `Date.now()` as `when` and the matching `tag`, and update `schema.ts`. For the full cross-package recipe (core defaults, sync schema, ESP32 BLE, UI page) see "Adding a New Setting" in the root `AGENTS.md`.
- `books.id` is a random 8-char hex string (generated at import), also used as `book.hash` on the ESP32 for identity verification
- `isActive` on `books`: boolean, at most one row true at a time - marks the book currently on the ESP32
- `books.size` is the **UTF-8 byte length** of the content string (`utf8ByteLength(content)`), not the JS `.length`. This matches the byte count the ESP32 uses for progress calculation.

## BLE

**Client:** `src/ble/client.ts` - `BLEClient` class, exported as `bleClient` singleton (scan, connect, disconnect, state)
**Characteristics:** `src/ble/characteristics/` - pure functions grouped under the `ble` object
**Context:** `src/contexts/BLEContext.tsx` - app-wide connection state, auto-scan/connect, `onConnected` hook
**Book sync:** `src/contexts/BookSyncContext.tsx` - active book, position sync, file transfer
**UUIDs:** imported directly from `@lesefluss/ble-config` workspace package (no local constants file)

Usage pattern:
```ts
import { ble, bleClient, BLEConnectionState } from "../ble";

await ble.readSettings();
await ble.writePosition(1234);
await ble.transferBook(content, "book.txt", onProgress);
```

- Scans for "Lesefluss", auto-connects when exactly 1 device found
- On connect: position sync runs automatically (device vs app - furthest wins); when the single-book device holds an older content revision than the app, its offset is mapped onto the current revision and the current text is sent again
- Saves last connected device to SQLite
- BLE status badge (bluetooth icon) between the two tab bar tabs

## Book Import (`src/services/book-import/` + `packages/book-import`)

- Shared parser/source logic lives in `packages/book-import`: pipeline, parser registry (`BOOK_FORMAT_LOADERS`, each format a lazy import), TXT/MD/HTML/EPUB/PDF/FB2/DOCX/MOBI parsers, shared utilities, and `sources/blob` / `sources/url`.
- `runImportPipeline(input, options, onProgress)` returns a `BookPayload` only. It never writes SQLite or the filesystem.
- `src/services/book-import/index.ts` is the app compatibility wrapper used by hooks. It composes source acquisition → shared parse → `commitBook()` and preserves the existing public API (`importBook`, `importBookFromBlob`, `importBookFromClipboard`, `importBookFromUrl`, `importBookFromText`).
- Capacitor-only sources stay local: file picker via `@capawesome/capacitor-file-picker`, clipboard via `@capacitor/clipboard`, and Android share intent plugin glue.
- `commit.ts` stays local because it writes SQLite and saves original files to `Directory.Data/books/{id}.ext` via `@capacitor/filesystem` on native.
- URL imports pass the app's `CATALOG_URL` into the shared URL source; PDF imports pass the Vite `pdf.worker.mjs?worker` loader into the shared PDF parser.
- **Covers.** Every cover goes through `normalizeCover` / `normalizeCoverDataUrl` (`packages/book-import/src/utils/cover-image.ts`): the EPUB parser on extraction, the PDF parser via `encodeCover` on its page-1 render, and `commitBook` / `commitSeries` as the last gate. Longest side capped at `COVER_MAX_SIDE` (600 px), WebP where the platform encodes it (Android WebView, Chrome), JPEG otherwise (Safari), PNG for a transparent source without WebP; quality steps down until the cover fits `COVER_BUDGET_BYTES` (30 KiB). A WebP/JPEG/PNG cover already within 600 px counts as final (even over budget, so probe, parse and commit never re-encode it twice); a remote URL (web-novel covers), anything the runtime cannot decode (SVG, Node) and anything whose header is unreadable or declares more than `MAX_DECODE_PIXELS` is kept as-is. Covers stored before this normalization are shrunk once per device by a background pass after startup (`startCoverShrink` in `src/services/covers/shrink-legacy-covers.ts`): it writes the cover column only (sync stamps untouched), waits on the web legacy store, keeps covers it cannot shrink and is marked done in Preferences only after a full pass. Covers of books and series arriving through a pull go through `normalizeIncomingCover` before they are stored. A cover the reader picks on the edit page (LESE-332) is stored apart in `books.custom_cover` (WebP/JPEG, `BOOK_CUSTOM_COVER_MAX_CHARS`, via `prepareBookCoverImage` in `services/covers/collection-cover-image.ts`) and wins over the file's cover everywhere (`getBookCovers`, `getBookDisplayCover`, stats); reset sets it to null. It syncs with its own stamp `customCoverUpdatedAt`, newest wins. Glossary entries carry an optional picture (`glossary_entries.image`, 128 px square, `GLOSSARY_IMAGE_MAX_CHARS`, LESE-16) shown in the avatar and the reader badge.
- **FB2, DOCX, MOBI/AZW3** (LESE-293) build one HTML document each and run it through the shared converter (`convertDocument` in `convert/document.ts`), with images through `ImageStore` / `ImageSource`. Their files are untrusted: XML parts go through `parseBookXml` (`utils/untrusted-xml.ts`: no DOCTYPE/entities, a depth cap), zip parts through `utils/zip.ts` (`withZipErrors` maps zip failures to the caller's codes, a ratio cap), MOBI through its own bounded parser in `parsers/mobi/` (no library). A `.zip` or `.cbz` goes through `zip-format`: exactly one FB2 entry imports as that book; otherwise a `.cbz` name makes a comic, an unreadable `.fb2.zip` is `IMPORT_DAMAGED`, and any other `.zip` is `ZIP_NOT_COMIC`. Refusals throw `IMPORT_DAMAGED`, `IMPORT_PASSWORD`, `IMPORT_DRM`, `IMPORT_KFX`, `IMPORT_UNSAFE_XML`, `IMPORT_TOO_DEEP`, `IMPORT_IMAGE_TOO_LARGE`, each with its toast in `pages/library/import-errors.ts` and listed in folder-watch `FAILS_FOR_GOOD`. The original's format syncs (`originalFormat`) only to a server that announces `original-formats:v2`.
- Original `.epub` / `.pdf` / `.fb2` / `.fbz` / `.docx` / `.mobi` / `.azw3` / `.azw` / `.prc` files are saved on native only; TXT/HTML/MD content is stored as plain text in `book_content`, and a text book's original is also kept and sent to Lesefluss cloud (see CONTEXT.md "Originals").
- **Body images (EPUB, FB2, DOCX, MOBI).** The EPUB path is described below; the other three emit the same `images` / `imageAnchors` through the shared converter.
  - Parse: `extractParagraphsWithLinks` also returns the `<img>` / `<picture>` / `<figure>` / SVG `<image>` elements it meets, each with a char offset but contributing no characters, so `content` is byte-identical to what it was before images were captured (figure captions are still dropped for the same reason). The EPUB parser loads each distinct image once from the archive (`key` = resolved archive path), skips images it cannot load or over the per-image and per-book caps with a warning, and emits `BookPayload.images` plus `BookPayload.imageAnchors` (byte offset of the first text after the image; the content byte length for a trailing image). An image-only page (a map) anchors at the start of the next section with text. Kindle emits every image twice; identical src at the same anchor collapses to one.
  - Prepare: `prepareImage` downscales to a 1600 px longest side and re-encodes (JPEG for photos, PNG kept for transparent or line-art sources), flags line art from a 64x64 sample. The app runs it in a Web Worker (`image-prepare.ts`, injected via `pipelineOptions.prepareImage`, in-thread fallback when `Worker` is missing or the worker fails).
  - Store: `addBookWithContent` converts anchors with "first word at or after the byte" (not `wordOf`, which floors: an anchor on a `# ` heading marker must land on the heading's first word) into `book_content.image_anchors` (`[{word, key, alt}]`). `commitBook` writes row, text, word index and anchors, returns, and only then copies the original file and writes the image rows in the background (`storeBookImages` → `addBookImages`: one insert per row with a yield and a liveness check so a delete stops it; `bookKeys.images` is invalidated periodically so an open reader picks figures up).
  - Repair: if the app was killed mid-write, the reader repairs the book on its next open. `repair-images.ts` diffs anchor keys against stored rows and, on native with the original file on disk, reads it with `readNativeFile` (never `Filesystem.readFile`, which OOMs the bridge on a 5 MB file), loads just those zip entries (`loadEpubImages`), prepares and stores them, once per book per session.
  - Read: `queries.getBookImages(bookId)` (metadata) and `queries.getBookImageData(bookId, key)` (one data URL).
  - Upgrade (`services/book-upgrade/`): a book without its original or images (one pulled from sync arrives as `txt` with `filePath` null, or an EPUB imported before images) gains them from an original through one pipeline, `runUpgradePipeline`. `matchOriginal` maps the original's text onto the stored text (byte-identical fast path, else the aligner off the main thread, refused below its thresholds); the steps (`UPGRADE_STEPS`: styling, images) write only what the book shows beside its text. The text, its word numbering and everything anchored to words (position, highlights, bookmarks, sessions) stay. Three triggers: a re-import the confirm sheet matched (`findUpgradeTarget` → `upgradeFromReimport`), the first open of an EPUB with a kept original and an older importer (`wantsUpgradeOnOpen` → `upgradeOnOpen`, once per importer version and session), and a catalog book without an original here (`upgradeFromCatalog`, downloads the EPUB in the background).
- `removeBook()` cleans up both DB rows and disk files.
- Import shows parser progress where supported (EPUB/PDF).

### epubjs quirks (types are incomplete/wrong)

- `spine.length` exists at runtime but is not in the type definitions - cast needed
- `section.load()` returns `Promise<Element>` at runtime but types say `Document` - cast needed
- `spine.items` exists at runtime but is not typed - use `spine.each()` (typed) to iterate sections or `spine.get(i)` for indexed access
- `book.loaded.cover` resolves to `string | undefined` at runtime despite types saying `Promise<string>`
- `book.archive` can be `undefined` at runtime despite types saying `Archive` - guard before use
- `PackagingMetadataObject` types are correct: use `.creator` (not `.author`) for the author field

## Database queries (`src/db/queries/books.ts`)

- All IDs are `string` (8-char hex), not integers
- **`updateBook(id, data)`** - generic partial updater, accepts any subset of `Book` fields. Use this instead of raw SQL or adding single-field helpers. e.g. `updateBook("a1b2c3d4", { isActive: true })`, `updateBook("a1b2c3d4", { position: 1234, lastRead: Date.now() })`
- **`addBookWithContent(book, content, coverImage?, chapters?)`** - inserts into both `books` and `book_content` tables. `book.id` must be provided (generated by caller).
- **`deleteBook(id)`** - deletes from both tables (content first, then metadata). For full cleanup including disk files use `removeBook()` from `bookImport.ts`

## React Query (`src/services/db/hooks/`)

All DB reads and writes in React components go through `queryHooks`, not raw `queries.*` calls. Raw `queries.*` still exists for non-React code (services, contexts) and for high-frequency fire-and-forget writes (position saves in the reader).

### Usage pattern

```ts
import { queryHooks } from "../services/db/hooks";
import { bookKeys, settingsKeys } from "../services/db/hooks/query-keys";

// Reads
const { data, isPending }  = queryHooks.useBooks();
const { data: book }       = queryHooks.useBook(id);
const { data: content }    = queryHooks.useBookContent(id);
const { data: settings }   = queryHooks.useSettings();

// Writes (mutations - auto-invalidate the relevant queries)
const importBook  = queryHooks.useImportBook();
importBook.mutate({ onProgress: (pct) => setProgress(pct) });

const deleteBook  = queryHooks.useDeleteBook();
deleteBook.mutate(book);

const save = queryHooks.useSaveSettings();
save.mutate({ wpm: 400 });
```

### Key conventions

- **`staleTime: Infinity`** globally - SQLite is local; data only changes when we write. No background refetching.
- **Mutations handle invalidation** - every `useMutation` has an `onSuccess` that invalidates the right keys.
- **Key hierarchy** - `bookKeys.all = ['books']` is a prefix of `bookKeys.detail(id) = ['books', id]`, so invalidating `bookKeys.all` cascades to all detail/content queries.
- **Position saves in the Reader** use raw `queries.updateBook()` directly - fire-and-forget, high-frequency writes.
- **Browse mode** (reader): the position controller (`reader/position/`) owns it; a jump that only previews, or a too-fast manual scroll, saves nothing until reading resumes. The rules are `docs/reader-position-design/`; see CONTEXT.md "Browse mode".
- **Non-React callers** (BLE contexts, bookImport.ts) use raw `queries.*` for writes; call `queryClient.invalidateQueries()` if UI refresh needed.
- **`useIonViewWillEnter`** in Library calls `qc.invalidateQueries({ queryKey: bookKeys.all })` to refresh when navigating back from the reader.
- **Settings pages** use `useAutoSaveSettings()` - optimistic cache update on every change, debounced DB write (300ms). Replaces the old draft-then-save pattern. `updateSetting(key, value)` for individual fields, `replaceAll(patch)` for bulk updates (e.g. loading from BLE). Flushes pending writes on unmount.

## Book Reader (`src/reader/`)

One reader opens every book: the route `/tabs/reader/$id` renders `reader/shell/reader-shell.tsx`, which picks the text shell (`text-book-shell.tsx`), the page shell for a page book (`page-book-shell.tsx`) or the PDF page view (`pdf-page-shell.tsx`). The architecture is ADR-0008: an own renderer without virtualization, built around a DOM-free position controller.
- `reader/model/`: the book model from the stored [book markup](../CONTEXT.md#book-markup); a book without markup is rebuilt from its text by `legacyMarkup()`.
- `reader/dom/`: sections rendered once as plain DOM outside React (`render-section.ts`), typography and `reader.css`.
- `reader/layouts/`: the scroll and page layouts behind one interface; they report only user navigation.
- `reader/position/`: the position controller, its owners and the save writer. The rules and the case matrix are `docs/reader-position-design/` (part 3 is the matrix, pinned by `position/__tests__/case-matrix.cases.ts`).
- `reader/decorations/`, `reader/overlays/`, `reader/input/`: highlights, search hits and the spoken word through the CSS Custom Highlight API; badges, the goal line and the reading ruler as overlays; taps, selection and swipes.
- `reader/pages/`: page books (comics, scanned PDFs, fixed-layout EPUB); `reader/pages/marks/` the [drawings](../CONTEXT.md#drawing) on their pages (stored as `page_marks`).
- `reader/shell/`: the React chrome (header, scrub bar, sheets, browse strip, RSVP and read-aloud bridges). The header's actions are entries of `action-list.ts`, most important first; `readerHeaderFold()` (`pages/reader/header-width.ts`) says how many the header holds, and ⋯ (`reader-menu.tsx`) takes the rest above its own rows. Ambient sound that is on is pinned to the header, outside that count. The opening header (`reader-opening.tsx`) uses the same list and fold, so nothing shifts when the book loads.

`src/pages/reader/` keeps the pieces the shell shares: RSVP (`rsvp-view.tsx`, `use-rsvp-engine.ts`), read aloud (`use-read-aloud.ts`), sessions, the selection toolbar, the dictionary, glossary, search and the appearance popover.

### Position = UTF-8 byte offset

All positions are **UTF-8 byte offsets** into the content string - the same number the ESP32 stores in `position.txt` and reports over BLE. This is critical: use `utf8ByteLength()` (`@lesefluss/core`, wraps `TextEncoder`) everywhere offsets are calculated. Never use JS `.length`, which counts UTF-16 code units and diverges for any non-ASCII character.

### Reading themes

Themes are listed once in `theme/registry.ts` (`THEME_REGISTRY`: id, light or dark side, classes, swatch, background); Settings > Appearance, the Aa popover, onboarding, `boot/theme.js` (first paint, written at build time by `vite.config.ts`), `index.html`'s theme-color and the desktop window background all read it. Built-in colours live in `theme/variables.css` (`:root`, `.dark`, `.theme-sepia`, `.dark.high-contrast`) and `theme/themes.css` (the newer built-ins). High contrast counts as dark: its classes are `dark high-contrast`, so every `dark:` variant applies.

Synced settings `themeLight` and `themeDark` hold the pick per side (a registry id or `custom:<uuid>`); `themeMode` (`manual`, `system`, `scheduled`), `themeManual`, `themeScheduleFrom`/`To` and `themeKept` stay on the device. `readerTheme` is only the legacy mirror older apps read (`legacyThemeFor`). An id this device does not know shows the side's default (`DEFAULT_THEME_BY_MODE`, `resolveSideTheme`) and the setting is kept. The night schedule is set times only (`theme/schedule.ts`; `boot/theme.js` repeats the rule for the first paint). Custom themes are four colours (`custom_themes` table, synced newest-wins through `sync_custom_themes` with tombstones, theme files in `packages/core/src/theme-file.ts`); `deriveThemeTokens` (`theme/custom-theme.ts`) turns them into inline tokens on `<html>`. Text below 3:1 only warns: a hard-to-read theme picked on this device gets the 15 s "Keep this theme?" toast (`contexts/use-hard-to-read-guard.ts`). `.theme-safe` redraws a subtree in the default tokens, so Reset theme to default and the way to it stay readable under any theme. E-ink mode renders `light` with no custom tokens and disables theme choice, without changing the stored picks.

The reader takes its colours from theme tokens like every screen: `--reading-text`, `--reading-heading`, `--reading-muted`, `--progress-track` and `--progress-fill` sit beside the app tokens in `theme/variables.css`, `theme/themes.css` and `theme/eink.css`, and custom themes derive them too; they are the reader's own values, not aliases of app tokens. Themes change colours only, never font weight, size or spacing: page mode's layout cache does not key on the theme, so a metric change would leave pagination stale. High contrast's extra cues (highlight underlines, the spoken word's underline, glossary rings) are box-shadows and text decorations for that reason. In high contrast, `focalLetterColorFor()` lightens the red and blue RSVP focal presets; the stored colour is unchanged.

### Progress, contents and browse

The scrub bar (`reader/shell/scrub-bar.tsx`) scrubs and jumps; `pages/reader/percent-go-to.tsx` jumps to a percent. Contents (`ContentsList`, from the book's outline) marks the current chapter (`aria-current`) and scrolls it near the top of the half-height sheet; serials use `SeriesChapterList`. A fast scroll or a jump that only previews enters browse, shown by the browse strip ("Browsing · not saved"), and nothing is saved while it shows (`docs/reader-position-design/`).

### Highlights & annotations

Long-press any word to enter selection mode (haptic tick via `services/haptics.ts`); keep the finger down and drag to extend, or drag the two handles afterwards. Desktop: mouse-drag across words.

The floating toolbar has two steps:
- **actions** (unsaved selection): Highlight, Note, Look up (any selection; it opens the lookup drawer), Glossary, Comment (buddy read only). Highlight and Note save with the last-used colour (`localStorage` `lesefluss:highlight-color`); Note saves first so a note is never lost.
- **styled** (saved highlight): colour swatches, Note, Share (buddy read only), Delete.

Tapping a saved highlight, or long-pressing it, selects it in the styled step; dragging a handle then resizes it (committed on release). There is no close button: tapping outside dismisses, and a saved highlight stays saved. The Highlights tab of the annotations sheet lists all highlights; tap to jump.

- Offsets stored as UTF-8 byte word-start offsets
- Overlapping highlights allowed; most-recently-created color wins visually
- Deleting a book cascades to its highlights (`deleteHighlightsByBook` called in `deleteBook`)
- Highlights are drawn as CSS custom highlights (`reader/decorations/`), never as per-word elements
- Handles use `touch-action: none`; during a long-press drag `reader/input/` blocks `touchmove` so the page doesn't scroll, and page mode ignores the drag instead of swiping

### Dictionary lookup

Tap the marked word a second time, or Look up on a selection → opens the lookup drawer (`pages/reader/dictionary-modal.tsx`). Its top row holds Translate (Google Translate page, source auto, target the device language), Search the web (DuckDuckGo) and Search Wikipedia, all opened through `openLink`; nothing leaves the device before one is tapped. Below it are sections, one per source, each loading and failing on its own: the Dictionary, then Wikipedia (`pages/reader/lookup-wikipedia-section.tsx`). A selection is trimmed of its surrounding punctuation but keeps its inner spaces (`lookupText` in `pages/reader/lookup-text.ts`), so a phrase is looked up whole; over `MAX_LOOKUP_WORDS` (6) words it is a passage, and the drawer queries nothing and keeps only the action row. A lookup opens at one fixed height (`h-[min(36rem,85vh)]`) with a scrolling body, and each section reserves its answer's height while loading, so no answer arriving moves the bottom-anchored drawer; a new section follows the same rule.

The Dictionary section reads the catalog's `GET /dictionary` endpoint, backed by our own Wiktionary-derived data. Results cached permanently by react-query, keyed by word *and* book language.

The Wikipedia section fetches the REST page summary (`services/wikipedia/client.ts`) from the edition of the book's language (device language without one), with no cookies and no referrer; only the looked-up text is in the request. It shows the extract with "Read on Wikipedia" and the CC BY-SA line, says when the title is ambiguous, has no article, or Wikipedia was not reached. The web and desktop CSPs allow only that summary path (`WIKIPEDIA_SUMMARY_SOURCE` in `packages/core`).

The word is sent with its original casing and no normalisation — the server owns the lookup-key rule, so there is one definition of it rather than two that can drift, and casing disambiguates German homographs ("Bäume" the trees vs "bäume" the verb).

Shows part of speech, up to 3 definitions per part of speech, and examples. Inflected forms resolve to their lemma and show the relationship ("Sprüche → Spruch"). When the answering language differs from the book's, a chip names it, so a fallback is never silently authoritative. Wiktionary CC BY-SA attribution is rendered with every entry — a licensing requirement, not decoration.

### Read aloud, shown as "Listen" (Android only)

- **Native** (`android/.../TtsPlayer.java`, `TtsService.java`, `TtsPlugin.java`): `TtsPlayer` is a process singleton that owns the `TextToSpeech` queue, so play, pause, skip and the sleep timer keep working while the WebView's JS is frozen with the screen off. It tracks the spoken word inside the current sentence from `onRangeStart` and resumes mid-sentence by speaking `text.substring(offset)` with utterance id `"<segment>:<offset>"`. Audio focus loss and `ACTION_AUDIO_BECOMING_NOISY` pause it and rewind `ttsRewindWords` on the next play. `TtsService` is a `mediaPlayback` foreground service holding the MediaStyle notification (cover, chapter, prev/next sentence, stop); the `MediaSession` takes lock-screen, Bluetooth and car buttons. The manifest's `<queries>` entry for `TTS_SERVICE` is required on Android 11+.
- **JS** (`src/services/tts/`): `segments.ts` slices the raw content (`WordIndex.charOf`) into sentence utterances with `Intl.Segmenter` (60-word cap, heading `#` markers blanked to keep offsets); `index.ts` (`ReadAloud`) sends 300 segments at a time (about half an hour) and answers `needMore`; `listen-sessions.ts` (`ListenRecorder`) turns the native playback log into `mode: "listen"` session rows (persisted through `services/reading-sessions`, shared with the reading tracker); `pace.ts` turns the WPM setting into the engine's rate multiplier, learning each voice's pace at rate 1 from what it speaks (per-device, localStorage); `voices.ts` holds per-language voice choices (`settings.tts_voices` JSON keyed by primary language).
- **Reader** (`pages/reader/use-read-aloud.ts`, `read-aloud-controls.tsx`, `reader/shell/use-voice.ts`): while active the voice owns the position (an owner of the position controller). The spoken word is marked with a CSS custom highlight, never React state, and followed unless Follow the voice is off; in RSVP the voice drives `RsvpViewHandle.showWord`. Position saves are throttled to 2 s and flushed on pause/stop/unmount; the visual session tracker is off while read aloud is on, playing or paused.
- **Settings**: `routes/tabs/settings/read-aloud.tsx` (device-local `tts_*` columns, migration `0042_read_aloud.sql`); speed is `tts_wpm`, never a raw multiplier.
- **Rollout**: the server must accept `listen` sessions (web migration `0039_listen_session_mode.sql`) before an app that records them ships, or the whole sync push is rejected.

### Ambience, shown as "Ambient sound"

- **Rule** (`src/services/ambience/plan.ts`): a pure function from the setting, the open reader or settings page, whether the mix was started in this sitting, and the blocks (voice, session pause, background, master volume 0) to what should sound. `controller.ts` holds that state for the whole app and imports `engine.ts` (Web Audio) only with the first sound, so nothing loads while ambience is off.
- **Sounds**: `public/ambience/<version>/*.mp3` with the loop points and credits in `sounds.json`; the noises are generated (`noise.ts`). Changed files need a new version directory, since clients cache them for good.
- **Settings**: `ambience_mix` syncs, `ambience_on` (Start and Stop in the mixer) and `ambience_auto_start` (start with a book, or wait for a tap) are device-local; emptying the mix stops it. A mix synced in while one plays waits for Start or the next book. A server row without a mix never blanks the local one; `adoptServerSettings` stamps the row so the next push carries it.
- **Saved mixes**: own rows (`saved_mixes`, `services/sync/saved-mix-sync.ts`) with tombstones.
- **Piano pieces** (`music.ts`, `music-store.ts`, `music-fetch.ts`): the pieces of `pieces.json` are fetched one by one from the catalog's `/music/<hash>.mp3` into `music/` (its own store, not the originals), checked against their hash. What is on the device is read from the files, never from a flag; a piece that does not play is checked against its hash and deleted when damaged (`recheckPiece`). `checkMusic()` reads the files and the catalog's index, which also names withdrawn pieces to delete; `startMusicDownload()`, `cancelMusicDownload()` and `removeMusic()` drive the run, and `useMusicState()` shows it from any page. With piano switched off, all of it reads `unavailable` and asks nothing.
- **Piano playback**: `piano.ts` is the layer in the engine, `playlist.ts` the shuffle, `piece-player.ts` plays one piece as overlapping segments. The mixer's Music group is `components/ambience/music-line.tsx`; only Settings removes pieces.
- **Which pieces ship**: `scripts/build-music.mjs` writes `pieces.json` with every piece of its list that is not `pending`; adding one is a data change (`apps/catalog/music/README.md`). `IS_PIANO_ON` in `pieces.ts` is the one switch to ship without piano; the manifest's `draft` holds a set back until it has been heard.
- **Unplugged headphones** (`NoisyAudioPlugin.java`, `services/noisy-audio`): Android only; `use-stop-when-unplugged.ts` stops a running mix in the foreground. No audio focus is taken, so other apps play on.
- **Rollout**: web migrations `0105` and `0106` go out before an app that syncs mixes.

### Library interaction model (`BookCard.tsx`)

- **Short tap** (< 400ms) → `history.push('/reader/:id')`
- **Long press** (≥ 400ms) → action sheet (Set active on device / Delete)
- `onTouchMove` cancels the long-press timer so grid scrolling never accidentally triggers the action sheet

## Cloud Sync (`src/services/sync/`)

Full-snapshot sync with the web server. Shared Zod schemas and types in `@lesefluss/core`.

**Auth:** Native uses Better Auth client (`auth-client.ts`) with `VITE_SYNC_URL` env var (points to `https://lesefluss.app`) and a Bearer token kept by `services/secure-store` (the OS keyring on the desktop, Preferences on Android until LESE-270.1). Web embed uses same-domain cookie auth (no token needed).

**Sync protocol:** `pullSync()` → GET `/api/sync`, merge (last-write-wins by `updatedAt`). `pushSync()` → POST `/api/sync` with full local snapshot; a 200 answer carries the stamps the server clamped, which the client adopts (`adoptBookStamps`, `adoptSettingsStamp`, the cached React Query book rows via `adoptCachedBookStamps`, and an open reader follows via `onLoweredRevision`). The pull's `serverTime` gives the device its clock offset (`services/sync/server-clock.ts`, kept in Preferences); book position and metadata stamps and the settings stamp use it (`serverNow`, `nextPositionRevision`), so an offline edit from a clock running ahead is not stamped in the future. Setting the clock back drops the offset until the next pull. `fullSync()` = pull then push. `SYNC_ENABLED` flag controls whether sync runs (`!!SYNC_URL || IS_WEB_BUILD`).

**Auto-push:** All DB mutation hooks (`useImportBook`, `useDeleteBook`, `useSaveSettings`, `useAddHighlight`, `useUpdateHighlight`, `useDeleteHighlight`) call `scheduleSyncPush()` on success - debounced 2s POST (5s for settings to absorb rapid slider changes).

**Auto-pull:** `SyncContext` triggers `fullSync()` on mount (if logged in) and on app resume.

**Concurrency:** `withSyncLock()` uses a promise-chain queue to prevent concurrent pull/push from racing.

**What syncs:** books (metadata, position, and full content/cover/chapters for cross-device restore - content only pushed once per book), settings (syncable fields only, not device-specific like BLE/brightness), highlights and glossary entries (server tombstones deletions; an entry's picture is an optional field, so an older client's push keeps it), reading goals (always: they are plans, not stats), reading sessions (only while `syncStats` is on). Sessions push incrementally against a watermark, so a deletion never travels as an omission: `/api/sync/delete-session`, `/api/sync/delete-sessions` (up to 500 ids a call; against a server without it the client falls back to one call per id) and `/api/sync/wipe-sessions` tombstone server rows, and each pull sends `sessionTombstonesSince` and gets back the ids deleted since (`deletedSessionIds` + `deletedSessionIdsAsOf`), which it hard-deletes locally. A push never revives a tombstoned session. When the cloud storage quota refuses book content (413), the book is kept on a local block (`services/sync/content-quota.ts`) with its size and not re-uploaded until a pull reports enough free space for it; a background push that refuses books the user has not been told about raises one warning toast naming them, while a manual "Sync now" reports every still-blocked book. Settings → Cloud Sync shows usage and the not-backed-up books, and book detail marks them. Own-storage connections (`services/connectors/`) sync only their label, kind, display host and plain-http flag (`connectors:v1`); the address and keys stay in the native secure store (`SecureStorePlugin`) and never reach a backup, which carries the same row as sync so a restored watched folder or streamed book keeps its connection.

**Plain http:** the base network config permits cleartext only so a confirmed own-storage connection can reach a home server. Every native HTTP path must refuse http itself through `CleartextGuard` (`NativeHttpPlugin`, its hidden WebViews, `ImageProxyWebViewClient`); only `ConnectorHttpPlugin` may send http, and only to the host the user confirmed. `PlainHttpGuard` (installed by `LeseflussApplication`) refuses http for every `HttpURLConnection` in the process, which covers the clients inside Capacitor, its plugins and other libraries (CapacitorHttp's handler, Filesystem `downloadFile`, CapacitorSQLite's download, `AssetUtil`, Firebase's push image). OkHttp bypasses it, so every OkHttp client asks `CleartextGuard` itself. The confirmed connection stays on OkHttp, and the factory never gets an allowlist. A dependency that sets its own `URL.setURLStreamHandlerFactory` crashes the app at start; the stock `CapacitorHttp` plugin is replaced by `DisabledCapacitorHttp`, which refuses every call. A debuggable build whose `server.url` is http (`pnpm live`) skips `PlainHttpGuard`, because the Bridge fetches the live page through `HttpURLConnection`. `NetworkPathsTest` lists every registered plugin with how it reaches the network and counts the network call sites per app source file: a new plugin or call site fails it until reviewed. It sees first-party sources and plugin registration only, not transitive dependencies.

**UI:** Settings → Cloud Sync sub-page (`settings/sync.tsx`). Sign in/up form when logged out; email, last synced, sync now, cloud storage usage with the not-backed-up books, sign out when logged in.

## Conditional CSS Classes

Never use template literals to append conditional class names - Biome strips the leading space, breaking the output (`"foo bar"` becomes `"foobar"`). Use a plain ternary instead:

```tsx
// Wrong - Biome will remove the space before "active"
className={`sidebar-item${isActive ? " active" : ""}`}

// Correct
className={isActive ? "sidebar-item active" : "sidebar-item"}
```

## UI

- **4 tabs:** Library (default), Explore, Social, Settings. Social lives in `src/pages/social/` (friends, requests, invite link, blocked users); invite deep links are documented in `docs/deep-links.md`
- **Desktop/web:** sidebar nav replaces tab bar (`desktop-sidebar.tsx`) - brand link (→ `/` on web, static on native), Library and Settings nav items
- BLE status badge between tabs on mobile (no dedicated connection page)
- **Library:** book grid (3 cols), cover art, progress bar, "On device" badge; empty state; FAB to import; sync button in header (triggers cloud sync); short tap → reader; long press → action sheet; transfer progress modal
- **Settings:** hub page linking to RSVP, Appearance, Device, Cloud Sync sub-pages, export, changelog, onboarding, and the website feedback form
- **Reader:** full-screen reader (see Book Reader above), word highlight, back button, dark/light theme toggle, progress bar, TOC navigation, dictionary lookup; position syncs bidirectionally with ESP32
- **Toasts:** only through `components/toast.tsx`, shown bottom-center above every visible `[data-toast-clear]` element (`components/toast-offset.ts`); mark any new fixed bottom bar or button with `data-toast-clear`
