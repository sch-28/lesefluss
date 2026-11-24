# 3.0 exit checklist

What has to be true before 3.0 ships, and before the new reader becomes the default (LESE-92.25).
Tick a line only with its evidence.
Device items live in `docs/device-checklist-3.0.md`.

## Exit criteria

Each item is checked by the release gate, a device-checklist line or a step below.

- [ ] Every "must" row of the E1 carry-over table below passes, by an e2e spec or a device-checklist line.
- [ ] RSVP and read aloud run on the new renderer under the D5 owner rules (ADR-0005, `docs/e1-gate-report.md`). (LESE-92.7, LESE-92.13)
- [ ] Position harness green: `pnpm --dir apps/capacitor e2e:position`, part of the release gate; it runs alone on one worker. `pnpm e2e` leaves `e2e/position` out: its timed rests flaked under four parallel workers. (LESE-103, LESE-134.2, LESE-240)
- [ ] Main-suite 1 fps specs green: the release gate's framed part runs them (`@lowfps`, one worker); `pnpm --dir apps/capacitor e2e:lowfps` runs them alone. (LESE-103, LESE-251)
- [ ] Format fidelity suite green, unit and Chromium, part of the release gate. (LESE-85)
- [ ] Private fidelity run on your own EPUBs: `FIDELITY_EPUB_DIR=<folder> pnpm --dir apps/capacitor fidelity:private`. (LESE-85)
- [ ] The first CI fidelity run (`.github/workflows/fidelity.yml`) is green. It runs only on a PR or push to `main`, so it comes from the PR in Ship below. (LESE-85)
- [ ] ESP32 round trip green: `pnpm --dir packages/core test` (the word-index serialize round trip and byte-word mapping, the tokenizer v2 golden), also in CI's package-tests job.
- [ ] Screen-reader retest done: TalkBack section of the device checklist. (LESE-92.10)
- [ ] Android WebView budgets met on the Pixel and the Boox: the result table of the device checklist, verdict go. (LESE-80.1, LESE-134.3)
- [ ] Known 3.0 limit accepted: in the new page layout a figure-only page reopens on the page holding its anchor word, not on the figure page (rows C3p, C3p2, C3p3, C3q; no figure-page hint). (LESE-232)
- [ ] Known 3.0 limit accepted: on the web app a frozen tab that holds the library cannot be taken over by "Use it here"; the user closes that tab, then the other tab opens the library (row N19b; no steal or fence). (LESE-246)
- [ ] Module budgets (D4): reader `index.tsx` is composition only, no virtualization dependency.
- [ ] One week of dogfooding with zero position regressions, below. (LESE-134.4)
- [ ] Telemetry error budget met: zero `reader_save_dropped` and `reader_restore_off` from the dogfooding devices, below. (LESE-92.17, LESE-134.4)
- [ ] Integration tests run on a throwaway Postgres: green. `bash scripts/integration-pg.sh`, part of the full gate. (LESE-85, LESE-228, LESE-226)

### E1 carry-over table

"must" means needed before the default flips.

| Feature | How on the new renderer | Flip |
|---|---|---|
| Highlights (4 colours) + notes | Highlight API groups per colour; notes as before | must |
| Glossary names: underline + avatar badge | underline via Highlight API; badges as overlay elements | must |
| Goal line at % | overlay element from `rectsFor` | must |
| Read-aloud follow | active-word highlight via Highlight API; follow scroll under the voice owner (D5) | must |
| Active-word underline, search hits | Highlight API | must |
| Reading ruler (multi-line) | overlay from line rects | can follow |
| Page mode, spread, page-turn animation | CSS columns + transform (D4) | must |
| Scroll mode | real DOM per section, append-below (D4) | must |
| Chapter headings, links, figures | come from the format (D2); image zoom | must |
| Footnote popups | from footnote references (D2) | must |
| Typography, themes, high contrast, e-ink | CSS on one document | must |
| Browse mode, session tracker, read spans | controller events → spans | must |
| Tap zones, two-finger tap, long-press word, word at point | one document; `caretPositionFromPoint` | must |
| Keyboard shortcuts | one document, no forwarding | must |
| Selection toolbar | native selection on one document | must |
| RSVP | own RSVP engine over the canonical stream | must |
| Web serials, TXT, MD, articles, PDF text | all in the format | must |
| Goal chip, buddy-read markers, live board, dictionary, scrub, wake lock, volume keys | outside the text | must |
| Screen readers | real semantic DOM (headings, lists, tables); re-test | must |

Not built yet in the new reader, so these rows cannot pass today: swipe page turn in page layout, RSVP keyboard and default RSVP mode, read-aloud controls beyond pause and stop, buddy-read discussion, fullscreen parity, dictionary on second tap, serial chapter buttons (LESE-252, LESE-253, LESE-254).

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

Run on the staging database, where the dev build's events land, from a shell that already has access (no URL or secret here). Record the result on LESE-134.4 before the staging database is deleted:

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

## Staging copy for the dogfood week

LESE-134.10. Staging is a copy of production that the dev build reads against for the week; production stays on 2.2 until the release. None of this has been run by an agent; these steps are yours. Every command runs from a shell that already has access to both databases; no URL or secret goes here.

1. Dump production and restore it into a new, empty staging database (`pg_dump --format=custom`, then `pg_restore --no-owner` into the staging database).
2. Deploy the 3.0 server against the staging database with its own env. Apply every server migration up to `0065_sync_blobs` to the copy, never to production.
3. Staging env, each one different from production:
   - `BETTER_AUTH_URL` is the staging https origin; it is also the origin server functions accept.
   - `BETTER_AUTH_SECRET` is new, so no production session cookie works on staging.
   - Google and Discord OAuth list the staging origin's `/api/auth/callback/google` and `/api/auth/callback/discord` as redirect URIs.
   - Mail off or redirected: `RESEND_API_KEY` unset, or a key whose sender only reaches you. Copied accounts are real people.
   - Push off: `FIREBASE_SERVICE_ACCOUNT_BASE64` unset, so no copied device gets a notification.
   - `LESEFLUSS_ALLOW_DEV_APP=true` (LESE-134.9). Production keeps it unset.
   - Proxy: `LESEFLUSS_CLIENT_IP_HEADER` and `LESEFLUSS_TRUSTED_PROXY_HOPS` as in the deploy checks below (LESE-230); the staging app port is bound to loopback too.
   - Images: a separate R2 bucket for staging, with its own `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` and the same CORS rule with the staging origin (LESE-85.5). The production bucket is never written from staging: the sweep would delete images production still names.
   - `ARTICLE_BOOK_FORMAT` as production will have it at release (unset for 3.0).
   - Catalog `COVER_CACHE_DIR` on its own volume, not production's.
4. The staging origin shows it is staging (another host name, `SENTRY_ENVIRONMENT=staging`), so no one mistakes it for production. `SENTRY_ENVIRONMENT` tags server errors only: the web client reads the build-time `VITE_SENTRY_ENVIRONMENT`, so set that in the staging build too, or staging browser errors report as production.
5. Staging's Coolify app tracks the `3.0.0` branch; production's does not.
6. Build the dev app against it (next section). Time migrations `0064` and `0065` on the copy (`0064` rewrites no table): that is how long the production deploy takes to migrate.

Check:

- [ ] The staging origin's `GET /api/sync` (signed in) answers with `serverCapabilities`; production's does not until the release.
- [ ] Signing in on staging sends no mail or push to anyone but you.
- [ ] An image synced on staging lands in the staging bucket only.
- [ ] After the week, the telemetry result recorded on LESE-134.4 and the carry-back below: the staging database, the staging bucket and the cover volume are deleted.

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

## Day one: carry the week back

LESE-134.11. The week's reading lives on staging and in the dev build; production never saw it. `bash scripts/integration-pg.sh` (a throwaway Postgres, migrated first) runs this procedure end to end against the real sync server, in both orders below (`carry-back.integration.test.ts`; run without a database, every suite is skipped and a green run proves nothing): the week's sittings, goal and streak reach production once, production's further position, newer revision and deletion win, and new highlights, bookmarks and books arrive once.

Rehearse it once on staging before the release, with a second copy as the stand-in for production:

1. [ ] Take a fresh production dump on rehearsal day (the start-of-week dump lacks the week's production changes that step 7 checks), restore it into a second throwaway database and run the 3.0 migrations on it. Point a second server at it, as "production" for the rehearsal, with the staging env above, `LESEFLUSS_ALLOW_DEV_APP=true` included.
2. [ ] In the dev build: Settings > Backup & export > Full backup. Keep the zip.
3. [ ] On a second device (or after the zip is copied off the phone: this wipes the week's dev install): `pnpm --dir apps/capacitor build:dev-app --server <rehearsal origin> --install`, fresh install or cleared data, and stay signed out. The installed release app is 2.2 against production and cannot stand in.
4. [ ] Restore the dev build's backup there, signed out. The summary shows every book, highlight and sitting of the week.
5. [ ] Only now sign in to the rehearsal server and let it sync.
6. [ ] Stats: the streak counts every day of the week, and the day before it; today's minutes match the dev build's.
7. [ ] A book read further on production during the week, and not read in the dev build after that, keeps production's position (positions merge by the latest read, so a later read in the dev build from its older spot wins); a book deleted there stays deleted; a book revised there opens at the revision, at the word the dev build stopped at.
8. [ ] Highlights and bookmarks of the week are there once each, on the same words as in the dev build.
9. [ ] Restore the backup a second time and sync: no count changes.

Then the same steps with production itself, after the 3.0 deploy, in the 3.0 release app (Play internal track), not the dev build: production leaves `LESEFLUSS_ALLOW_DEV_APP` unset, so the dev app's Google and Discord sign-in are refused there. Sign in with the method the account uses on production.

In a dev build, avoid Upgrade book and re-adding a catalog book during the week, or restore the backup into a library already signed in: either can give the book a text that production's copy lacks, and the restore summary then names it instead of carrying its marks.

For a book revised on staging during the week (Upgrade book, a catalog re-add): production holds the older text, so the restore names it in the summary when the two texts are too far apart, and its marks stay in the backup file. Restoring signed out into a fresh install, then signing in, stays the recommended order: production's state then arrives in one pull on top of the week, and nothing of the release app's own library mixes in. It is no longer a workaround (LESE-134.13): restored into a library already signed in that took production's newer revision of a book, the backup's position, highlights, bookmarks and sittings on that book are counted onto the words of the revision held there. A book whose two texts are too far apart to align is named in the restore summary and left untouched; the backup file still holds its position and highlights. A book some mark of which landed beside words the held text lacks is named too.

## Version cross-checks

LESE-134.12. Old clients and old servers meet 3.0 during the rollout.

- [ ] The 2.2 drill green: `bash scripts/integration-pg.sh` migrates a throwaway Postgres and runs it (`pnpm --dir apps/web test:drill:2.2` against an empty database fails on missing tables; without a database the suites are skipped): a 2.2 client beside a 3.0 client on the 3.0 server loses nothing and never writes its old text over a revision.
- [ ] `pnpm --dir apps/capacitor exec vitest run src/services/sync/__tests__/older-server.test.ts src/services/db/driver/__tests__/upgrade-from-2.2.test.ts` green: the 3.0 app pauses sync against a 2.2 server, and a 2.2 database upgrades through every migration with its rows unchanged.
- [ ] Before production is deployed, the 3.0 app signed in to it shows "Your sync server runs an older version of Lesefluss" in the library and pushes nothing. Web app only: on Android the 2.2 server's CORS refuses the 3.0 sync headers, so sync fails before the notice can show; the older-server unit test covers that path.
- [ ] Device: before the update, pull the 2.2 app's database over adb (`run-as app.lesefluss`, copy the SQLite file out) and keep it. Update to 3.0 from the Play internal track (Android release below), not a sideload. The library, every position, highlight and the streak are as before; a sync goes through.

### Held copies whose first text was replaced

LESE-229. On the staging copy at the end of the week, before it is deleted, and on production right after the 3.0 migrations ran; from a shell that already has access (no URL here). `content_rev` arrives with `0061_book_revisions`, so a 2.2 database has no such column. Counts copies at the first revision whose text differs from the owner's live book:

```sql
SELECT (o.content_rev = 1) AS owner_on_first, count(*)
FROM sync_book_copy c
JOIN sync_books h ON h.user_id = c.user_id AND h.book_id = c.book_id
JOIN sync_books o ON o.user_id = c.origin_user_id AND o.book_id = c.origin_book_id
WHERE c.origin_user_id <> c.user_id
  AND h.content_rev = 1 AND NOT h.deleted
  AND NOT o.deleted AND o.content IS NOT NULL
  AND h.content IS DISTINCT FROM o.content
GROUP BY 1;
```

- [ ] `owner_on_first = true`: 0 expected; each one is a copy a holder overwrote before LESE-229. Record the count on LESE-229.
- [ ] `owner_on_first = false`: the owner moved on to a revision; these differ by design. Record the count.

## Default flip

LESE-92.25. Your decision, one of two variants; tick the one that ships:

- [ ] **Flip in 3.0.0:** after the exit criteria and the dogfood week, before the release commit, so the gated build is the one that ships the flip. Every line below applies.
- [ ] **The new reader stays in Labs for 3.0.0:** skip the lines below; the Play text and the What's new entry keep "in Labs" as they are, and the flip ships in a later release with this section.

- [ ] Preconditions done: LESE-92.1 to 92.24, 103.3, 103.7, 103.8, 134.2; LESE-134.3 and 134.4 run; LESE-227. (LESE-92.25)
- [ ] The new reader is the default; the labs setting is gone. (LESE-92.25)
- [ ] With no remote flag, a book opens at its legacy word. (LESE-92.25)
- [ ] Rollback works: set `READER_FLAGS={"v":1,"readerDefault":"legacy","legacy":{"contentHashes":[],"originKeyPrefixes":[]}}`, restart the server (read once at start), check `GET /api/reader-flags` echoes it; every book then opens in the legacy reader (the app caches the flag, max-age 300 s). (LESE-92.25, LESE-92.11)
- [ ] The legacy reader stays selectable for at least one minor release; its removal is LESE-224. (LESE-92.25)
- [ ] Play text (`docs/play-store-notes-3.0.0.md`) and the What's new entry in `packages/core/src/changelog.ts` rewritten for the flip: neither says "in Labs" any more.

## Release commit

- [ ] Capacitor 8.5.3 in the release; no 2.2.x hotfix. (LESE-228.3)
- [ ] The build sends `book-format:v1` in its sync capabilities (`CLIENT_SYNC_CAPABILITIES`, packages/core). (LESE-85.1)
- [ ] `scripts/release.sh <version>`: bumps VERSION_CODE and VERSION_NAME and the package versions. (LESE-134)
- [ ] Changelog date set in `packages/core/src/changelog.ts` (no placeholder left). (LESE-134)
- [ ] Play text in `docs/play-store-notes-3.0.0.md` matches what ships (the flip variant above). (LESE-134)
- [ ] Play data safety declaration still matches the telemetry (Diagnostics, optional).

## Release gate

Run on the tree the release commit section leaves, before you commit it.

- [ ] The full gate green: `pnpm check-types && pnpm -r --filter '!lesefluss' --if-present test && bash scripts/integration-pg.sh`. The release gate runs no type check, unit or integration test.
- [ ] `pnpm --dir apps/capacitor gate:release` green on Linux. (LESE-134.2)
- [ ] `pnpm --dir apps/capacitor e2e:dbscale` run by hand: a measurement, no part of either gate; compare with the last run.

Its parts, in order: controller case matrix (`vitest run src/reader/position`), position harness, renderer performance (open, fling, decorations, page turn, font change at 1x and 4x, thresholds in `apps/capacitor/e2e/release-gate/thresholds.json`), format fidelity unit, format fidelity Chromium, framed specs (1 fps, one worker, `@lowfps` included), `pnpm e2e` (the new-reader specs included), `pnpm e2e:app`. A part whose spec filter selects no test fails before it starts.

- [ ] Known red specs: none left, or each one named here with its ticket. (LESE-134.7)
- [ ] After the gate: `pnpm --dir apps/capacitor run sync` before any `cap run` (e2e:app leaves a web build in `dist`).

- [ ] Commit the release (no tag yet: a `v*` tag publishes the APK at once, see Ship). (LESE-134)

## Ship

Server before app: a 2.2 app is safe on a 3.0 server, a 3.0 app pauses on a 2.2 server.

1. [ ] Open a PR from `3.0.0` to `main`: CI and the fidelity workflow run (pushing `3.0.0` alone runs nothing).
2. [ ] CI and fidelity green; merge.
3. [ ] The server env of the deploy checks below set; deploy the catalog, then the web server (it migrates on start).
4. [ ] The deploy checks below pass.
5. [ ] The Android release below.
6. [ ] Tag `v<version>` on the merged release commit and push the tag: the Release workflow publishes the APK as a GitHub release (`assembleRelease` only, no AAB), so it waits until the server runs 3.0. (LESE-134)
7. [ ] Once 3.0.0 is live on Play: set `LATEST_ANDROID_VERSION=3.0.0` on the server and restart, so 2.2 users get the update nudge.

## Deploy checks

- [ ] `BETTER_AUTH_URL` is the public https origin. Server functions accept it as the caller's origin even when the proxy forwards an internal scheme or host. (LESE-228.1, LESE-230)
- [ ] Rate limits key on the client address the Coolify proxy (Traefik) appends to `x-forwarded-for`, the rightmost entry. `LESEFLUSS_CLIENT_IP_HEADER` and `LESEFLUSS_TRUSTED_PROXY_HOPS` stay unset unless another proxy sits in front: Cloudflare in front means `LESEFLUSS_CLIENT_IP_HEADER=cf-connecting-ip`, and only while the origin is reachable through Cloudflare alone. (LESE-228, LESE-230)
- [ ] The app port is reachable only through the Coolify proxy: no host port published for the container on a public interface (Coolify's "Ports Mappings" empty; docker-compose.yml binds 127.0.0.1 only), and `curl -m 5 http://<server-ip>:3000/` from outside the server fails. A client that reaches the app directly writes its own `x-forwarded-for` and picks its rate-limit bucket. Coolify's Traefik is 2.11.9 / 3.1.3 or newer: older ones let a client strip `x-forwarded-for` through the `Connection` header (CVE-2024-45410). (LESE-230)
- [ ] After deploy: on two networks (home wifi and phone data), sign in with a wrong password four times quickly on the first; the fourth answers "too many requests", and a wrong password on the second still answers "invalid". The server log shows neither `[rate-limit] request without a trusted client address` nor better-auth's "could not determine a client IP" warning. Signed in on https://lesefluss.app, navigating between pages sends `_serverFn` requests that answer 200, none 403 (DevTools, Network). Browsers send `Sec-Fetch-Site`, which passes before the origin is compared, so this shows server functions work, not that `BETTER_AUTH_URL` is right. That is checked from a terminal: `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' https://lesefluss.app/_serverFn/x` answers 403, and the same call with `Origin: https://lesefluss.app` answers anything but 403. (LESE-230)
- [ ] Catalog `COVER_CACHE_DIR` points at a mounted volume; unset, covers are lost on every redeploy. (LESE-109)
- [ ] `ARTICLE_BOOK_FORMAT` unset or off for 3.0: clients before 3.0 never receive book-format articles. Turn it on in a later release. (LESE-85.8)
- [ ] Every server migration up to `0065_sync_blobs` applied: the web container runs them on start, so the deploy is the migration. There is no down migration: if the deploy goes wrong, roll forward with a fix, never back to the 2.2 image. (LESE-85, LESE-85.5)
- [ ] `READER_FLAGS` unset (every book in the new reader) or a value that matches the schema in `packages/core/src/reader-flags.ts`; an invalid value falls back to the new reader with only a warning. `GET /api/reader-flags` answers with the value you set. (LESE-92.11)
- [ ] better-auth advisories: decision recorded. (LESE-228)
- [ ] R2 bucket created, the four secrets `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` set in Coolify, and a bucket CORS rule allowing GET and PUT with `Content-Type` from `https://lesefluss.app`, `https://localhost` and `capacitor://localhost`, before deploy; without them books sync without their figures. After deploy, watch `POST /api/sync/blobs/prepare` for 404 and 429 answers in the access log. (LESE-85.5)
- [ ] R2 bucket lifecycle rule that deletes objects under the `uploads/` prefix one day after creation. The server moves a finished upload to `blobs/` and sweeps expired ones, so the rule only catches a staged object whose removal failed or that was PUT after its sweep. (LESE-85.5, LESE-246)

## Android release

- [ ] The Play AAB: `pnpm --dir apps/capacitor build:aab` locally on the release commit, then upload it to the internal track. Its versionCode comes from `release.sh` (`.env.deploy`); the workflow computes MAJOR*10000+MINOR*100+PATCH for the APK, so the two differ. Play takes only the AAB's.
- [ ] From the internal track: R8 smoke test, the Pixel section of the device checklist, the 2.x update line of the version cross-checks.
- [ ] Promote to production.

## Open user decisions

- [ ] Every open review-brief decision on LESE-109, 134.1, 134.5, 134.6 and 134.7 answered. (LESE-134)
