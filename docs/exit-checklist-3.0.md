# 3.0 exit checklist

What has to be true before the new reader becomes the default (LESE-92.25) and 3.0 ships.
Each line names its source. Tick a line only with its evidence.
Device items live in `docs/device-checklist-3.0.md`.

## Exit criteria

From docs/release-3.0.0-plan.md §2.

- [ ] Every "must" row of the E1 carry-over table passes, by an e2e spec or a device-checklist line. (plan §2)
- [ ] RSVP and read aloud run on the new renderer under the D5 owner rules. (plan §2, LESE-92.7, LESE-92.13)
- [ ] Position harness green: `pnpm --dir apps/capacitor e2e:position`, part of the release gate. (plan §2, LESE-103, LESE-134.2)
- [ ] Main-suite 1 fps specs green: `pnpm --dir apps/capacitor e2e:lowfps` (not in the release gate; e2e:position already runs its own 1 fps tests). (LESE-103)
- [ ] Format fidelity suite green, unit and Chromium, part of the release gate. (plan §2, LESE-85)
- [ ] Private fidelity run on your own EPUBs: `FIDELITY_EPUB_DIR=<folder> pnpm --dir apps/capacitor fidelity:private`. (LESE-85)
- [ ] The first CI fidelity run (`.github/workflows/fidelity.yml`) is green. (LESE-85)
- [ ] ESP32 round trip `tokenize(serialize(words)) == words` green. (plan §2)
- [ ] Screen-reader retest done: TalkBack section of the device checklist. (plan §2, LESE-92.10)
- [ ] Android WebView budgets met on the Pixel and the Boox: the result table of the device checklist, verdict go. (plan §2, LESE-80.1, LESE-134.3)
- [ ] Module budgets (D4): reader `index.tsx` is composition only, no virtualization dependency. (plan §2)
- [ ] One week of dogfooding with zero position regressions, below. (plan §2, LESE-134.4)
- [ ] Telemetry error budget met: zero `reader_save_dropped` and `reader_restore_off` from the dogfooding devices, below. (plan §2, LESE-92.17, LESE-134.4)
- [ ] Integration tests run on a throwaway Postgres: green. (LESE-85, LESE-228)

## Dogfooding, one week

The rule (LESE-134.4):

- Read daily with the labs reader on, on the Pixel and on the web.
- Diagnostics on on every Android device (Settings > Diagnostics). The web sends no telemetry, so on the web you report any wrong position yourself.
- The clock starts at the last commit that touches position code.
- It restarts on any position regression, and on any change to position code.
- Done after 7 days with zero dropped-save and zero restore-off events, and no wrong position seen.

Record on LESE-134.4:

- [ ] Start date:
- [ ] Commit the clock started at:
- [ ] Telemetry query result (counts per type):
- [ ] Bugs filed, if any:
- [ ] End date:

### The telemetry query

Events land in the server table `telemetry_events`, posted to `/api/telemetry` (LESE-92.17).
Columns: `type`, `message`, `app_version`, `platform`, `os_version`, `webview_version`, `session_id`, `extra` (jsonb), `created_at`.

Run on the production database, from a shell that already has access (no URL or secret here):

```sql
SELECT type, app_version, count(*)
FROM telemetry_events
WHERE platform = 'android'
  AND created_at >= '<clock start date>'
  AND type IN ('reader_save_dropped', 'reader_restore_off')
GROUP BY 1, 2;
```

For each row, read `extra` and `message` of the single events too:

- `reader_save_dropped`: a save that did not land. `extra.source` says which path. Must be 0. Note: it also fires for a save still in flight after 3 s (LESE-92.17 d-1); look at each one.
- `reader_restore_off`: the kept word was off screen after open. `extra.off` (words off), `extra.mode` (scroll or page). Must be 0.

Look at too, no budget:

- `reader_enrichment_mismatch` (`extra.textLength`, `extra.sections`): book markup rejected.
- `reader_long_task_scroll` (`extra.ms`): a long task while scrolling.
- `reader_section_open` (`extra.ms`, `extra.words`): open time on real devices.
- `position_save_failed`, `position_flush_skipped`, `position_rejected_by_server`, `db_write_error`.

Info events are capped at 3 per type per launch, every type at one per 30 s, and all events at 50 per launch, so a count is a floor, not a rate.

## Dev build on the phone

LESE-134.9. The dogfooding week runs in the dev build against staging (LESE-134 decision of 2026-11-22). No agent installed it; these steps are yours.

1. Staging server: set `LESEFLUSS_ALLOW_DEV_APP=true` in its env and restart it. Its Google and Discord OAuth apps must list the staging origin's `/api/auth/callback/google` and `/api/auth/callback/discord` as redirect URIs (LESE-134.10).
2. Build and install, phone on adb, release app left installed: `pnpm --dir apps/capacitor build:dev-app --server <staging origin> --install` (or without `--install`, then `adb install -r apps/capacitor/android/app/build/outputs/apk/debug/app-debug.apk`).

Check:

- [ ] `adb shell pm list packages | grep lesefluss` lists both `app.lesefluss` and `app.lesefluss.dev`. (LESE-134.9 ac-1)
- [ ] The launcher shows "Lesefluss" and "Lesefluss Dev", the dev icon on a dark-blue background. (ac-1)
- [ ] Open the release app: library, position and settings as before the install. (ac-1, ac-4)
- [ ] Dev app: sign in with email on the staging account; the library pulls from staging. (ac-2)
- [ ] Sign out, sign in with Google: the browser returns to "Lesefluss Dev" (no app chooser, the release app does not open) and the dev app is signed in. Same with Discord. (ac-2)
- [ ] Device link (sign in on a computer with the code): the dev app is signed in against staging. (ac-2)
- [ ] Open a book in the dev app: it opens in the new reader without the seven-tap unlock; Settings > Reader shows the Labs row on. (ac-3)
- [ ] Share a web page to "Lesefluss Dev" and open an EPUB with it from a file manager: each lands in the dev app only. (ac-1)
- [ ] The next release build (`build:aab`) still installs as `app.lesefluss`, named "Lesefluss", against production, labs locked. (ac-4)

## Release gate

- [ ] `pnpm --dir apps/capacitor gate:release` green on Linux, on the release commit. (LESE-134.2)

Its parts, in order: controller case matrix (`vitest run src/reader/position`), position harness, renderer performance (open, fling, decorations, page turn, font change at 1x and 4x, thresholds in `apps/capacitor/e2e/release-gate/thresholds.json`), format fidelity unit, format fidelity Chromium, `pnpm e2e`, `pnpm e2e:app`.

- [ ] Known red specs: none left, or each one named here with its ticket. (LESE-134.7)
- [ ] After the gate: `pnpm --dir apps/capacitor run sync` before any `cap run` (e2e:app leaves a web build in `dist`).

## Deploy checks

- [ ] `BETTER_AUTH_URL` is the public https origin. Server functions accept it as the caller's origin even when the proxy forwards an internal scheme or host. (LESE-228.1, LESE-230)
- [ ] Rate limits key on the client address the Coolify proxy (Traefik) appends to `x-forwarded-for`, the rightmost entry. `LESEFLUSS_CLIENT_IP_HEADER` and `LESEFLUSS_TRUSTED_PROXY_HOPS` stay unset unless another proxy sits in front: Cloudflare in front means `LESEFLUSS_CLIENT_IP_HEADER=cf-connecting-ip`, and only while the origin is reachable through Cloudflare alone. (LESE-228, LESE-230)
- [ ] The app port is reachable only through the Coolify proxy: no host port published for the container on a public interface (Coolify's "Ports Mappings" empty; docker-compose.yml binds 127.0.0.1 only), and `curl -m 5 http://<server-ip>:3000/` from outside the server fails. A client that reaches the app directly writes its own `x-forwarded-for` and picks its rate-limit bucket. Coolify's Traefik is 2.11.9 / 3.1.3 or newer: older ones let a client strip `x-forwarded-for` through the `Connection` header (CVE-2024-45410). (LESE-230)
- [ ] After deploy: on two networks (home wifi and phone data), sign in with a wrong password four times quickly on the first; the fourth answers "too many requests", and a wrong password on the second still answers "invalid". The server log shows neither `[rate-limit] request without a trusted client address` nor better-auth's "could not determine a client IP" warning. Signed in on https://lesefluss.app, navigating between pages sends `_serverFn` requests that answer 200, none 403 (DevTools, Network). Browsers send `Sec-Fetch-Site`, which passes before the origin is compared, so this shows server functions work, not that `BETTER_AUTH_URL` is right. That is checked from a terminal: `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' https://lesefluss.app/_serverFn/x` answers 403, and the same call with `Origin: https://lesefluss.app` answers anything but 403. (LESE-230)
- [ ] Catalog `COVER_CACHE_DIR` points at a mounted volume; unset, covers are lost on every redeploy. (LESE-109)
- [ ] `ARTICLE_BOOK_FORMAT` unset or off for 3.0: clients before 3.0 never receive book-format articles. Turn it on in a later release. (LESE-85.8)
- [ ] Every server migration up to `0065_sync_blobs` applied. (LESE-85, LESE-85.5)
- [ ] `READER_FLAGS` unset (every book in the new reader) or a value that matches the schema in `packages/core/src/reader-flags.ts`; an invalid value falls back to the new reader with only a warning. `GET /api/reader-flags` answers with the value you set. (LESE-92.11)
- [ ] better-auth advisories: decision recorded. (LESE-228)
- [ ] R2 bucket created, the four secrets `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` set in Coolify, and a bucket CORS rule allowing GET and PUT with `Content-Type` from `https://lesefluss.app`, `https://localhost` and `capacitor://localhost`, before deploy; without them books sync without their figures. (LESE-85.5)

## Android release

- [ ] Capacitor 8.5.3 in the release; no 2.2.x hotfix. (LESE-228.3)
- [ ] The build sends `book-format:v1` in its sync capabilities (`CLIENT_SYNC_CAPABILITIES`, packages/core). (LESE-85.1)
- [ ] `scripts/release.sh <version>`: bumps VERSION_CODE and VERSION_NAME and the package versions. (LESE-134)
- [ ] Changelog date set in `packages/core/src/changelog.ts` (no placeholder left). (LESE-134)
- [ ] Play text from `docs/play-store-notes-3.0.0.md`. (LESE-134)
- [ ] Play data safety declaration still matches the telemetry (Diagnostics, optional). (plan §5)
- [ ] R8 smoke test on the release build. (plan §5)
- [ ] The release build passes the Pixel section of the device checklist. (plan §5)
- [ ] Commit, tag `v<version>`, push the tag: the Release workflow builds APK and AAB. (LESE-134)

## Default flip

LESE-92.25. Only after everything above is ticked.

- [ ] Preconditions done: LESE-92.1 to 92.24, 103.3, 103.7, 103.8, 134.2; LESE-134.3 and 134.4 run; LESE-227. (LESE-92.25)
- [ ] The new reader is the default; the labs setting is gone. (LESE-92.25)
- [ ] With no remote flag, a book opens at its legacy word. (LESE-92.25)
- [ ] Rollback works: set `READER_FLAGS={"v":1,"readerDefault":"legacy","legacy":{"contentHashes":[],"originKeyPrefixes":[]}}`, restart the server (read once at start), check `GET /api/reader-flags` echoes it; every book then opens in the legacy reader (the app caches the flag, max-age 300 s). (LESE-92.25, LESE-92.11)
- [ ] The legacy reader stays selectable for at least one minor release; its removal is LESE-224. (plan §2, LESE-92.25)

## Open user decisions

- [ ] Every open review-brief decision on LESE-109, 134.1, 134.5, 134.6 and 134.7 answered. (LESE-134)
