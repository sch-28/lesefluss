# apps/desktop

The Electron shell (LESE-126). It loads the Capacitor app's web build from `app://localhost`; the app reaches the main process only through the preload bridge (`window.__LESEFLUSS_DESKTOP__`, typed in `apps/capacitor/src/services/desktop/bridge.ts`, channels in `src/shared/ipc-contract.ts`).

## How the app sees the desktop

Capacitor's `getPlatform()` is `"web"` in the desktop app, so `IS_WEB` and every `!isNativePlatform()` branch take the web path. Code that must tell the desktop app from a browser uses `IS_DESKTOP` (the bridge is there) or `IS_BROWSER` (`IS_WEB && !IS_DESKTOP`) from `utils/platform.ts`. `IS_WEB_BUILD` (the hosted web app, cookie session, service worker) is false: the desktop app signs in with a bearer token like Android (`NATIVE_SYNC_ENABLED`).

App lifecycle goes through `services/platform/app-events.ts`, not `@capacitor/app`: `onAppUrlOpen`, `getLaunchUrls` and `onResume` use the App plugin on Android and the bridge on the desktop (`deep-link:get-current`, `deep-link:url`, window refocus). A `lesefluss://` link reaches the app through `src/main/deep-link.ts`: cold-start argv and second-instance argv are queued until the page drains them, later links are sent to the page that drained, so each link arrives once. The page subscribes before it drains; a reload of the app's own page or a renderer crash re-arms the queue.

Credentials (the sync token, the sign-in verifier, pending sign-outs, `connector-secret:*`) go through `services/secure-store` in the app, which on the desktop is `secrets:*` to `src/main/keyring.ts`: values encrypted with `safeStorage` in `userData/secrets.json`, only the keys in `src/main/secret-keys.ts`. Without a real keyring (no Secret Service, or Linux's `basic_text`) a write fails with `E_NO_KEYRING` and nothing is stored; sign-in then tells the user to install GNOME Keyring or KWallet. On Linux the shell asks for `gnome-libsecret` itself, since Electron falls back to `basic_text` on desktops it does not recognise. E2E runs on a stand-in keyring (`LESEFLUSS_E2E_KEYRING=fake`, or `none`), never the machine's own.

Sign-in (LESE-126.5): the server hands the desktop (`app=desktop`, only with a PKCE challenge) a single-use code on `lesefluss://auth-callback`; any app can register that scheme, so the code is worth nothing without the verifier the desktop keeps in the keyring, and the website always asks before it hands the desktop a code (any local program could have opened the page). `app://localhost` is in the server's CORS list only, never a trusted auth origin or redirect target, so the desktop has no email and password form.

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
| `services/tts/availability.ts`, `pages/reader/use-read-aloud.ts` (both readers start through it), settings Listen row | native TTS | Web Speech | Web Speech; with no voices the Listen row says "Not available on this computer" and starting read aloud shows a toast instead. RSVP audio is not gated |
| `services/tts/index.ts` (`isAndroid`) | native engine | Web Speech | Web Speech |
| `utils/platform.ts` `installGuideKind` | none | iOS Add to Home Screen guide | none (`IS_BROWSER`) |
| `pages/library/index.tsx` web-limits line, settings `OnTheWebCard` | none | "needs the Android app" | none (`IS_BROWSER`) |
| `pages/library/app-update-notice.tsx` | Play Store button | reload to the waiting build | notice text only, no action; updates are 126.7 |
| `pages/mini/open-mini.ts` | no mini | Document PiP or pop-up | hidden: the window guard refuses pop-ups |
| settings feedback link | lesefluss.app/feedback, `app` | `/feedback`, `web-app` | lesefluss.app/feedback, `desktop-app`, platform `web` (the form knows no desktop) |
| `services/catalog/client.ts`, `services/serial-scrapers/fetch.ts`, `serial-scrapers/utils/throttle.ts` | direct fetch | catalog proxy | catalog proxy (web path); a Cloudflare block reads "not available in the web app" there too |
| `components/cloudflare-challenge.tsx` | challenge sheet | none | none (proxy path needs none) |
| `services/db/index.ts`, `services/db/driver/index.ts` | Capacitor SQLite | OPFS SQLite | desktop driver over IPC (126.2) |
| `services/blobs`, `book-upgrade/repair-images.ts` | Filesystem plugin, data dir | OPFS / IndexedDB | web path (OPFS) |
| `services/originals`, `originals/stream.ts`, `book-import/stored.ts`, `book-import/sources/read-file.ts`, `services/export/original.ts` | Filesystem plugin, native copy | OPFS | files in `userData/originals` (`src/main/originals.ts`), read by ranges over `original://local/<name>` (only stored names, only to the app's origin); a picked or dropped file is copied and hashed in the main process from its path (`webUtils.getPathForFile`), never through the page; export saves a copy through a save dialog; an app reset removes them; never "may be cleared" |
| `contexts/file-drop-context.tsx`, `components/app-shell/file-drop-overlay.tsx`, sidebar collections | none | none | files dropped on the main area import into the open collection or the library, on a sidebar collection into it; one at a time, with the import strip "(N of M)" and Cancel; a drop nothing takes is refused, never loaded in place of the app |
| `services/book-import/sources/*` (file picker, folder scan, clipboard), `pages/library/use-library-imports.ts` | plugins | file input, folder picker on desktop browsers; a refused clipboard opens a text box | web path (folder picker, text box); a picked page book is copied by the main process, as in the originals row |
| `services/backup/*`, `services/export/*`, `routes/tabs/settings/export.tsx`, library downloads (`book-detail`, `series-detail`, `book-highlights`) | write and share | download | download (save dialog) |
| `main.tsx` `removeStoredWebBackups`, `IS_WEB_BUILD` service worker | none | clears stored web backups; SW only in the web build | clears stored web backups; no SW |
| `utils/open-link.ts` | in-app browser / system | `window.open` | `window.open`, which the guard sends to the system browser |
| `pages/reader/use-fullscreen.ts`, `services/reader-window.ts` | immersive / reader window | Fullscreen API | Fullscreen API (permission granted) |
| `services/telemetry/index.ts`, `routes/tabs/settings/diagnostics.tsx` | on | off; "web app" copy | off and "web app" copy, as the web (getPlatform web) |
| `hooks/use-is-foreground.ts`, `services/reader-flags.ts`, `services/goal-reminders`, `services/social/cache.ts`, `services/update-check`, `utils/reconnect.ts`, `services/sync/original-upload.ts` | App resume / Network plugin | visibility and online events | web path (visibility, online events); reminders and Play update check off |
| `services/haptics.ts`, `services/volume-keys`, `services/selection-menu`, `contexts/theme-context.tsx` status bar, `services/position-mirror.ts`, `services/renderer-recovery.ts`, `services/device-info`, `services/book-series-backfill.ts`, `services/launch-intent.ts`, `lib/bootstrap-capacitor.ts` | native | off | off (web path) |
| `components/share-intent-handler.tsx` | share intents | Web Share Target / launch queue | web path; nothing feeds it on the desktop |
| `services/sync/*`, `services/authed-fetch.ts`, sign-in components, onboarding sync step, social signed-out | bearer token, Auth Tab | cookie session (`IS_WEB_BUILD`) | bearer token; browser sign-in opens the system browser with `app=desktop` and returns through `lesefluss://auth-callback` (code redeemed with the keyring's PKCE verifier); Sign in with your phone as on Android; no email and password form (the server refuses it from `app://localhost`, INVALID_ORIGIN) |
| `components/settings/app-version.tsx` | "Version x.y" | "Web app, updated <date>" | the web label for now; the desktop version line comes with updates (126.7) |
