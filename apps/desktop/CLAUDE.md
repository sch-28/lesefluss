# apps/desktop

The Electron shell (LESE-126). It loads the Capacitor app's web build from `app://localhost`; the app reaches the main process only through the preload bridge (`window.__LESEFLUSS_DESKTOP__`, typed in `apps/capacitor/src/services/desktop/bridge.ts`, channels in `src/shared/ipc-contract.ts`).

## How the app sees the desktop

Capacitor's `getPlatform()` is `"web"` in the desktop app, so `IS_WEB` and every `!isNativePlatform()` branch take the web path. Code that must tell the desktop app from a browser uses `IS_DESKTOP` (the bridge is there) or `IS_BROWSER` (`IS_WEB && !IS_DESKTOP`) from `utils/platform.ts`. `IS_WEB_BUILD` (the hosted web app, cookie session, service worker) is false: the desktop app signs in with a bearer token like Android (`NATIVE_SYNC_ENABLED`).

App lifecycle goes through `services/platform/app-events.ts`, not `@capacitor/app`: `onAppUrlOpen`, `getLaunchUrls` and `onResume` use the App plugin on Android and the bridge on the desktop (`deep-link:get-current`, `deep-link:url`, window refocus). A `lesefluss://` link reaches the app through `src/main/deep-link.ts`: cold-start argv and second-instance argv are queued until the page drains them, later links are sent to the page that drained, so each link arrives once. The page subscribes before it drains; a reload of the app's own page or a renderer crash re-arms the queue.

The database (LESE-126.2) is `userData/lesefluss.db`, opened by `node:sqlite` in a worker thread (`src/main/db-host.ts`, `db-worker.ts`, `sqlite-host.ts`); the page sends the driver's SQL over `db:call`. An authorizer refuses ATTACH and DETACH (VACUUM attaches too), so the page's SQL reaches no other file; extensions stay off. A transaction the page leaves open is rolled back when its renderer goes away and when the page opens the database again. A crashed page is reloaded (`window.ts`), at most once in 10 s so a page that keeps crashing stays down. The preload is checked against the app's `DesktopBridge` type (`satisfies`), so a member the app expects cannot go missing from the bridge unnoticed.

Credentials (the sync token, the sign-in verifier, pending sign-outs) go through `services/secure-store` in the app, which on the desktop is `secrets:*` to `src/main/keyring.ts`: values encrypted with `safeStorage` in `userData/secrets.json`, only the keys in `src/main/secret-keys.ts`. Without a real keyring (no Secret Service, or Linux's `basic_text`) a write fails with `E_NO_KEYRING` and nothing is stored; sign-in then tells the user to install GNOME Keyring or KWallet. On Linux the shell asks for `gnome-libsecret` itself, since Electron falls back to `basic_text` on desktops it does not recognise. E2E runs on a stand-in keyring (`LESEFLUSS_E2E_KEYRING=fake`, or `none`), never the machine's own.

Sign-in (LESE-126.5): the server hands the desktop (`app=desktop`, only with a PKCE challenge) a single-use code on `lesefluss://auth-callback`; any app can register that scheme, so the code is worth nothing without the verifier the desktop keeps in the keyring, and the website always asks before it hands the desktop a code (any local program could have opened the page). `app://localhost` is in the server's CORS list; it is a trusted auth origin only for a POST to `/api/auth/sign-in/email` (LESE-387: the email and password form, as on Android), which refuses any redirect target on it, and never a redirect target itself.

## Your storage and OPDS (LESE-126.9)

S3 and OPDS connections are kept by the main process (`src/main/connectors.ts`, `connector-store.ts`): `connectors:save` takes the whole config, encrypted like the secrets but in its own `userData/connectors.json`, which the `secrets:*` channels can neither read nor clear. `connectors:get` hands the page the config without its keys (S3 keys and the OPDS password empty), so a saved key never comes back to the renderer; a token inside an OPDS address is registered for redaction. Keys belong to their address: a save that changes the scheme, host or port (or a virtual-hosted bucket's host) drops the stored config before it checks the new one, so saved keys never reach another server; an S3 save without new keys then fails and the connection shows Not connected here (an OPDS catalog without a password saves without one). A save on the same address replaces the config whole, keys included.

Imports from a connection and Keep offline take PDFs and comics up to the page-file caps on the desktop, as on Android (`importCapOf`); a browser tab stays at the text import limit. The download is collected into Blob parts of 32 MB, then copied into `userData/originals`.

Every request from `services/connectors/connector-http.ts` goes through `connectors:open/read/cancel` (`src/main/connector-http.ts`): the page names a connection id (or, for Test connection, a draft config, allowed only its one request: the S3 `list-type=2&max-keys=1` listing of its folder or the OPDS catalog address; the page picks that address, so a draft reaches no more than saving the same config would) and a URL; main checks the URL against that connection (S3: its endpoint, bucket and prefix; OPDS: the catalog's origin), allows http only for a connection saved with the plain-http warning confirmed, signs (SigV4, Basic) itself, and fetches from main without the browser's CORS or the web provider list. Only GET and HEAD, `accept` and a sane `range` from the page, no userinfo, no link-local host (169.254/16, fe80::/10, IPv4-mapped, AWS's fd00:ec2::254), redirects never followed (the page sees the 3xx). An address is checked as written; a name is resolved first and refused when any of its addresses is link-local. LAN ranges stay allowed. The request itself goes through `connector-fetch.ts` (node:http/https, not `fetch`), whose socket connects only to an address that passes the same check, so a DNS answer that changes after the first check (rebinding) is refused too, as a network error. Bodies come back in chunks of at most 1 MB as the page reads them, capped at the request's limit (an error answer up to 64 KB, so its cause survives a small ranged read, without the access key id and signing input S3 echoes back); 30 s for an answer, 60 s between reads, 16 open per window, all dropped when the window navigates or closes. Errors are bare codes (`E_CONNECTOR_REFUSED`, `E_CONNECTOR_NETWORK`, `E_CONNECTOR_CONFIG`, `E_NO_KEYRING`, and `E_KEY_TEST_LIMIT` when a draft's test or a just-saved connection's first open finds the key-test budget it shares with pairing's Test used up), never a URL or a key. SigV4, the address check and the config schemas live in `packages/core/src/connectors`, which main bundles.

Connect another device (LESE-364) runs its handshake in main (`src/main/pairing.ts`, shape checks in `pairing-calls.ts`): the page calls `pair:call` with an engine op from `PAIR_OPS` and gets handles, sealed blobs, the check word and received connections without their keys. Main loads the keys to send from `connectors.json`, asks a native dialog that shows the check word and the labels before sealing them (the page cannot answer it), and saves received keys there itself; the relay calls (`/api/pair/*`) stay in the page.

## Web-novel pages (LESE-357)

The scrapers' requests (`services/serial-scrapers/fetch.ts`) go through `serial:fetch` (`src/main/serial-fetch.ts`, wired in `serial-fetch-host.ts`), not the catalog proxy, which Royal Road blocks. Main fetches with Electron's `net.request`, so the site sees Chromium's TLS and the browser's user agent without Electron's token; no cookies are sent or kept. Only the providers' hosts in `packages/core/src/serial-fetch.ts` (`SERIAL_PROVIDER_HOSTS`, a test keeps it equal to the registry), http(s), no userinfo or port; a name resolving to any private, loopback or link-local address is refused. Redirects are followed by main, at most 5, each hop checked again (host, then DNS); a POST is only ScribbleHub's chapter-list pagination, rebuilt from its fields (`serialPostAllowed`, which mirrors the catalog's `validateArticlePost`). An OK answer must be HTML, XHTML or JSON, at most 5 MB; an error answer comes back with its status (cut at 256 KB) so the app can tell a Cloudflare block; 20 s per request, 16 at once. Errors are bare codes (`E_SERIAL_REFUSED`, `E_SERIAL_NETWORK`, `E_SERIAL_TOO_LARGE`, `E_SERIAL_UNSUPPORTED`, `E_SERIAL_BUSY`). The address check and Chromium's connect are separate lookups, so DNS rebinding between them is not caught; only the providers' public names are ever asked.

## Tray, shortcut and Settings › Desktop (LESE-126.8)

Settings › Desktop (`routes/tabs/settings/desktop.tsx`, desktop app only) reads and writes `prefs.json` through `desktop-settings:*` (status through `desktop:status`); the main process checks every change (`src/main/desktop-settings.ts`, accelerators in `src/main/accelerator.ts`). Run in background is on by default, start on login off, and there is no shortcut until the user sets one (LESE-316).

- Tray (`src/main/tray.ts`): Show/Hide, Continue "<book>" for a book in progress, Settings, Quit. A Linux desktop without a StatusNotifier host (GNOME without the AppIndicator extension, Hyprland or sway without a bar that hosts one) has no tray, and so does one whose bus cannot be asked: closing the window quits, and Run in background is off and greyed out.
- Shortcut (`src/main/hotkey.ts`): `globalShortcut`, through the GlobalShortcuts portal on Wayland. Hyprland gets no grab; Settings shows a `bind = …, exec, lesefluss --toggle` line instead. A shortcut another app holds shows as taken, with the command for the desktop's own shortcut settings.
- A second `lesefluss --toggle` or `lesefluss://toggle` shows or hides the window (throttled); any other second start brings it forward.
- Start on login (`src/main/autostart.ts`): an XDG autostart entry on Linux, the login item elsewhere; it starts with `--hidden`, so the app waits in the tray.
- Quit and hide to the tray first ask the page to save the reading position (`app:flush-request`, at most 4 s, `src/main/flush.ts`); the page runs `flushPendingSaves`.

E2E fakes the tray (`LESEFLUSS_E2E_TRAY`) and the shortcut (`LESEFLUSS_E2E_HOTKEY`) in `e2e-hooks.ts`.

## Packaging and updates (LESE-126.7)

`electron-builder.yml` builds an AppImage and a deb (`pnpm build:linux`) and an unsigned NSIS installer (`pnpm build:win`) into `out/`, with `latest-linux.yml` / `latest.yml` beside them. The asar holds only `dist-electron/`, `dist/` and `package.json`: `main.cjs` bundles electron-updater, so no `node_modules` ships. `extraMetadata` sets `productName` to Lesefluss, so a packaged app's profile (database, keyring file, originals) is `~/.config/Lesefluss` (`%APPDATA%\Lesefluss`); dev runs keep `@lesefluss/desktop-dev`. The AppImage needs libfuse2 on the user's machine (`sudo apt install libfuse2t64` on Ubuntu 24.04), or `--appimage-extract-and-run`.

Fuses are flipped at package time: no run as Node, no `NODE_OPTIONS`, no inspector flags, app only from the asar, asar integrity on (Electron enforces it on Windows; on Linux the fuse is set but not checked), cookies encrypted. `pnpm check-fuses out/linux-unpacked/lesefluss` reads the fuse wire and starts the binary with `ELECTRON_RUN_AS_NODE=1`; CI runs it on every release.

Updates (`src/main/updater.ts`, wired in `updater-host.ts`, offered by the app's `services/update-check/desktop.ts`): the feed is this repo's GitHub releases, which are public. Nothing downloads until the user taps Update, nothing installs until Restart.
- AppImage: after the download the main process fetches `<asset>.sig` from the same release and checks it with Ed25519 against `UPDATE_PUBLIC_KEY_B64` in `src/main/update-key.ts`. The signature covers the offered version and the file's SHA-512 (`scripts/update-signing.mjs`), so an older signed AppImage cannot come back as a newer version. A missing, unreachable or wrong signature deletes the download and the app says the update failed. Restart checks the file electron-updater is about to move into place once more and refuses anything else; one download runs at a time. While the key is empty every AppImage update is refused.
- deb: never self-updates (it would need root); the app links to the release page.
- Windows: electron-updater checks the feed's SHA-512 only. The installer is unsigned (SmartScreen warns), so whoever can publish a release can ship a Windows update.
- A dev run, an unpacked build and any other Linux package never update.

E2E fakes the feed with `LESEFLUSS_E2E_UPDATE` (`e2e-hooks.ts`); it never reaches GitHub.

### The update signing key (once, by the maintainer)

1. On a trusted machine, never in an agent session: `node apps/desktop/scripts/gen-update-keypair.mjs <file>`. It prints the public half and writes the private half only into `<file>` (new, owner-readable only).
2. Put the public half into `UPDATE_PUBLIC_KEY_B64` in `src/main/update-key.ts` and commit it.
3. `gh secret set UPDATE_SIGNING_KEY < <file>` (or Settings > Secrets and variables > Actions), then delete `<file>`. The private half is never committed, printed or kept in an `.env`.

The release workflow signs each AppImage for the tag's version with `scripts/sign-appimage.mjs` and checks it with `scripts/verify-appimage.mjs` against the committed public key, so a release fails while either half is missing or they do not match. A key change strands installs that carry the old key: they refuse every later update and need a manual download.

### Release CI

`.github/workflows/release.yml` on a `v*` tag: `desktop-linux` (ubuntu-24.04: build, xvfb e2e, AppImage and deb, fuse check) and `desktop-windows` (NSIS) upload their files; `desktop-sign` signs the AppImage in a job that installs no dependencies, so no package's install script runs next to the key. The Android job waits for the desktop jobs and attaches the APK and every desktop file to the one release, and fails when the AppImage, its `.sig`, the deb, the Windows installer or a `latest*.yml` is missing. So until the signing key is set up, no tag releases anything, the APK included. Both desktop jobs set `apps/desktop/package.json` to the tag's version; `scripts/release.sh` bumps it too.

## E2E and the device checklist (LESE-126.10)

`pnpm e2e` builds the app and main and runs `e2e/tests/*.spec.ts` with Playwright's `_electron` against the app's own Electron: `--ozone-platform=headless` (no window on the screen; `LESEFLUSS_E2E_HEADED=1` shows one), also in release CI, where `xvfb-run` only wraps it. A spec launches the app with a throwaway profile and the e2e seams; mock servers listen on a free loopback port. What e2e cannot reach (drag regions, snap, real trays, the shortcut portal, packaged builds, SmartScreen) is on `docs/desktop-device-checklist.md`, run by hand before a release.

## Download page

The website's download page (`apps/web/src/components/desktop-section.tsx`) lists the AppImage, the deb and the Windows installer with their caveats. `DESKTOP_RELEASE` stays `null`, and the page links no file, until a release's CI has attached the desktop files; then set it to that version, and the links follow electron-builder's file names (`Lesefluss-<v>-x86_64.AppImage`, `lesefluss_<v>_amd64.deb`, `Lesefluss-Setup-<v>.exe` under `releases/download/v<v>/`).

## Platform sites (audit of LESE-126.3)

Desktop column: what the desktop app does today. "web path" means it shares the browser's behaviour on purpose.

| Site (apps/capacitor/src) | Android | Web | Desktop |
|---|---|---|---|
| `services/platform/app-events.ts`, `contexts/sync-context.tsx`, `services/deep-links/use-deep-links.ts` | App plugin: appUrlOpen, getLaunchUrl, resume | no links; resume on visibilitychange, which sync ignores in the web build (`NATIVE_SYNC_ENABLED`) | bridge links (`lesefluss://auth-callback` is the sign-in return, the only `lesefluss://` link the app acts on); resume when the window comes back from another app, at most once per 30 s; not while focus sits in a fixed-layout book's frame |
| `contexts/ble-context.tsx`, `routes/tabs/settings/device.tsx`, library and settings `BLEIndicator`, settings device rows | BLE | hidden (`IS_WEB`) | hidden (web path) |
| `services/ble/client.ts` `canRequestEnable` | asks to turn Bluetooth on | never reached | never reached (BLE hidden) |
| `services/push/index.ts` | FCM | off | off (getPlatform web) |
| `routes/tabs/settings/notifications.tsx` | push settings | "Notifications need the Android app" | the web copy (push off) |
| `services/share-card/share.ts` | Share plugin | Web Share, else download | download (Electron's save dialog), never the Web Share sheet |
| `pages/explore/share-link.ts`, `pages/social/invite-link.tsx`, `utils/clipboard.ts` | share sheet / plugin clipboard | copy link | copy link (clipboard permission granted) |
| `services/tts/availability.ts`, `pages/reader/use-read-aloud.ts` (the reader starts through it), settings Listen row | native TTS | Web Speech | Web Speech; with no voices the Listen row says "Not available on this computer" and starting read aloud shows a toast instead. RSVP audio is not gated |
| `services/tts/index.ts` (`isAndroid`) | native engine | Web Speech | Web Speech |
| `utils/platform.ts` `installGuideKind` | none | iOS Add to Home Screen guide | none (`IS_BROWSER`) |
| `pages/library/index.tsx` web-limits line, settings `OnTheWebCard` | none | "needs the Android app" | none (`IS_BROWSER`) |
| `pages/library/app-update-notice.tsx` | Play Store button | reload to the waiting build | notice text only, no action; desktop updates come as a toast from `services/update-check/desktop.ts` |
| `pages/mini/open-mini.ts` | no mini | Document PiP or pop-up | hidden: the window guard refuses pop-ups |
| settings feedback link | lesefluss.app/feedback, `app` | `/feedback`, `web-app` | lesefluss.app/feedback, `desktop-app`, platform `web` (the form knows no desktop) |
| `services/catalog/client.ts` | direct fetch | catalog proxy | catalog proxy (web path) |
| `services/serial-scrapers/fetch.ts`, `serial-scrapers/utils/throttle.ts` | direct fetch (OkHttp, WebView fallback) | catalog proxy | `serial:fetch` in main (see Web-novel pages), the phone's pacing |
| `components/cloudflare-challenge.tsx` | challenge sheet | none | "Cloudflare blocked <provider> on this computer" with Try again (no WebView to clear a challenge in) |
| `services/db/index.ts`, `services/db/driver/index.ts` | Capacitor SQLite | OPFS SQLite | desktop driver over IPC (126.2) |
| `services/blobs`, `book-upgrade/repair-images.ts` | Filesystem plugin, data dir | OPFS / IndexedDB | web path (OPFS) |
| `services/originals`, `originals/stream.ts`, `book-import/stored.ts`, `book-import/sources/read-file.ts`, `services/export/original.ts` | Filesystem plugin, native copy | OPFS | files in `userData/originals` (`src/main/originals.ts`), read by ranges over `original://local/<name>` (only stored names; the answer names the app's origin for CORS, as Electron passes no Origin to check); a part takes a stored name only when its SHA-256 matches the name, parts stop at 2 GB and at most two imports run at once; a picked or dropped file is copied and hashed in the main process from its path (`webUtils.getPathForFile`), never through the page; export saves a copy through a save dialog; an app reset removes them; never "may be cleared" |
| `contexts/file-drop-context.tsx`, `components/app-shell/file-drop-overlay.tsx`, sidebar collections | none | none | files dropped on the main area import into the open collection or the library, on a sidebar collection into it; one at a time, with the import strip "(N of M)" and Cancel; a drop nothing takes is refused, never loaded in place of the app |
| `services/book-import/sources/*` (file picker, folder scan, clipboard), `pages/library/use-library-imports.ts` | plugins | file input, folder picker on desktop browsers; a refused clipboard opens a text box | web path (folder picker, text box); a picked page book is copied by the main process, as in the originals row |
| `services/backup/*`, `services/export/*`, `routes/tabs/settings/export.tsx`, library downloads (`book-detail`, `series-detail`, `book-highlights`) | write and share | download | download (save dialog) |
| `main.tsx` `removeStoredWebBackups`, `IS_WEB_BUILD` service worker | none | clears stored web backups; SW only in the web build | clears stored web backups; no SW |
| `utils/open-link.ts` | in-app browser / system | `window.open` | `window.open`, which the guard sends to the system browser |
| `pages/reader/use-fullscreen.ts`, `services/reader-window.ts` | immersive / reader window | Fullscreen API | Fullscreen API (permission granted) |
| `services/telemetry/index.ts`, `routes/tabs/settings/diagnostics.tsx` | on | off; "web app" copy | the switch, off until turned on; platform "desktop", OS and version from the bridge |
| `hooks/use-is-foreground.ts`, `services/goal-reminders`, `services/social/cache.ts`, `services/update-check`, `utils/reconnect.ts`, `services/sync/original-upload.ts` | App resume / Network plugin | visibility and online events | web path (visibility, online events); reminders off; the update check asks the main process (`updater:*`, see Packaging and updates) instead of the Play Store |
| `services/haptics.ts`, `services/volume-keys`, `services/selection-menu`, `contexts/theme-context.tsx` status bar, `services/position-mirror.ts`, `services/renderer-recovery.ts`, `services/device-info`, `services/book-series-backfill.ts`, `services/launch-intent.ts`, `lib/bootstrap-capacitor.ts` | native | off | off (web path) |
| `components/share-intent-handler.tsx` | share intents | Web Share Target / launch queue | web path; nothing feeds it on the desktop |
| `services/sync/*`, `services/authed-fetch.ts`, sign-in components, onboarding sync step, social signed-out | bearer token, Auth Tab | cookie session (`IS_WEB_BUILD`) | bearer token; browser sign-in opens the system browser with `app=desktop` and returns through `lesefluss://auth-callback` (code redeemed with the keyring's PKCE verifier); Sign in with your phone and the email and password form as on Android (the server trusts `app://localhost` for that one sign-in request only) |
| `routes/tabs/settings/desktop.tsx`, settings index Desktop row, `components/app-shell/desktop-shell-sync.tsx` | none | none (the route redirects without the bridge) | tray, shortcut, start on login, system title bar; the tray's Continue and the save before quit or hide |
| `components/settings/app-version.tsx` | "Version x.y" | "Web app, updated <date>" | the web label for now; a desktop version line is still open (it touches the settings screen) |
| `services/connectors/*` (storage import, Keep offline, folder watch) | native HTTP; page-file caps (PDF 500 MB, comic 1.5 GB) | `fetch` under CORS; the text import limit (100 MB) | `connectors:*` transport in main; page-file caps as on Android; CBR stays Android-only |
