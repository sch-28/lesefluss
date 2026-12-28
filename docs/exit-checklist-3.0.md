# 3.0 exit checklist

What has to be true before 3.0 ships (LESE-92.25).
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
- [ ] Module budgets (D4): the reader shell is composition only, no virtualization dependency.
- [ ] One week of dogfooding with zero position regressions, below. (LESE-134.4)
- [ ] Telemetry error budget met: zero `reader_save_dropped` and `reader_restore_off` from the dogfooding devices, below. (LESE-92.17, LESE-134.4)
- [ ] Integration tests run on a throwaway Postgres: green. `bash scripts/integration-pg.sh`, part of the full gate. (LESE-85, LESE-228, LESE-226)

### E1 carry-over table

"must" means needed before 3.0 ships.

| Feature | How on the new renderer | 3.0 |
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
| Selection toolbar | own word selection (CSS highlight tint, two handles), the native one blocked | must |
| RSVP | own RSVP engine over the canonical stream | must |
| Web serials, TXT, MD, articles, PDF text | all in the format | must |
| Goal chip, buddy-read markers, live board, dictionary, scrub, wake lock, volume keys | outside the text | must |
| Screen readers | real semantic DOM (headings, lists, tables); re-test | must |

Swipe page turn, RSVP keys and default mode, fullscreen, dictionary on second tap and serial chapter buttons (LESE-252), the read-aloud controls (LESE-253), RSVP audio (LESE-261) and the buddy-read discussion (LESE-254) are built in the reader; their device lines are in the device checklist.

### Page books and PDF pages

3.0 shows pages for two kinds of book: a PDF with text in page view (its place stays a word), and a page book, a PDF with no text, whose place is one integer, `page × 1000`, out of `pages × 1000`. Comics and file sync are 3.1 (listed by name below the table). Each path below has its case-matrix row (`docs/reader-position-design/part-3.md` §17), tested in the release gate's case matrix, and a device-checklist line.

| Path | Holds | Rows | Device line |
|---|---|---|---|
| Import a scanned PDF | a page book on page 1, its cover, the report says pages | — (device only) | the scanned-PDF line (262.7) |
| Text PDF: open in page view, switch Text and Pages, relayout | no write | C9, C9b, C9c | 262.27 |
| Turns | text PDF: a turn saves the page's first word, an unlinked page saves nothing; page book: every turn saves its page, at any pace, never browse | C9d to C9g, C9k | 262.27, 262.7 |
| Jumps: slider, typed page, Contents, a page bookmark | browse with the way back; no write until Read here or reading on | C9h, C9j, C9o, C9s | 262.6, 262.8 |
| Zoom, fit, rotate | no write | C9i | 262.5 |
| Last page of a page book | finished; 95 % does not finish it | C9k | 262.7 |
| Background, kill, renderer loss | the same page reopens; the restart writes nothing | C9q, C9r | the page-book line after the scanned-PDF line, 262.26 |
| Sync between two 3.0 devices | the later turn wins | C9l | the staging lines (262.29) |
| Older clients and servers | none sends or takes a page book; a word entry never moves one | C9m, C9n | the 2.x staging line |
| Backup, restore, pull to a new device | pages, count, page and finished state kept | C9t | the page-book line |
| Keep one, then reading on the merged-away copy on a device that had not pulled the merge | the further place and the bookmarks reach the kept book; a bad target, a deleted book or an older client carries nothing | C9v, C9w; server: `page-book-sync.integration.test.ts` "a merged-away copy's tombstone" | the Keep one line after the duplicate line (LESE-282) |
| The same file on a second device (LESE-264.1, 264.2) | the book links up by the file's fingerprint and opens at the synced page; another file is refused by name | `apps/capacitor/src/services/originals/__tests__/`, `apps/capacitor/src/services/book-import/__tests__/page-book-link.test.ts` | the link-up line (264.2) |
| Backup with page books' files (LESE-264.7) | each file up to its cap is in the zip, the rest named in "N files not included"; a restore without the file opens the missing-file screen | `apps/capacitor/src/services/backup/__tests__/` | the backup-with-files line (264.7) |
| App migrations 0074, 0075, 0076; server 0067, 0068 | no position changes; every existing book stays a word book | C9u; server: `page-book-sync.integration.test.ts` "an older client's word entry never moves, recounts or clears a page book" | the 2.2 update line ("position and settings as before") |

- [ ] Every row above green in the case matrix (release gate) and every device line run, or its gap written next to it. (LESE-262.21)

Moved to 3.1 with the comics and file-sync cut (LESE-263 decision of 2026-11-26), each with its device line under the device checklist's "(3.1)" marks: CBZ (263.1), vertical scroll (263.2), right to left and More page options (263.3), double page (263.4), fixed-layout EPUB (263.5, 263.6), CBR on Android (263.7), comic budgets (263.8), CBR link-up and the web refusal (263.9), Sync this file (264.4), download on another device (264.5), Cloud storage and removal (264.6). The server and bucket lines for original files under Deploy (264.3, 264.6) stay open: they are owed before file sync ships. A 3.0 build from this tree still shows Sync this file (behind `SYNC_ENABLED` only), so they are owed before any app release; there is none before 3.1.0 is done. (LESE-264.8)

## Dogfooding, one week

The rule (LESE-134.4):

- Read daily, on the Pixel and on the web.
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
- `reader_position_counts` (LESE-315): how often the position rule stepped in, sent when a book is left or the app is suspended. `extra` maps a layout (`scroll`, `pages`, `page-book`) to counts per cause: refused settles `resize` (the keyboard included), `relayout` (late content), `nearForeign`, `endOfBook`, `voice`; `foreignFar` a far foreign scroll followed; `offeredSync`/`offeredDevice` a newer position offered with Go there and `takenSync`/`takenDevice` its tap; `staleSave` a save refused as older; `reopenOff` the reopen alarm. At most 10 batches per launch.

Info events are capped at 3 per type per launch, every type at one per 30 s, and all events at 50 per launch, so a count is a floor, not a rate.

## Staging copy for the dogfood week

LESE-134.10. Staging is a copy of production that the dev build reads against for the week; production stays on 2.2 until the release. None of this has been run by an agent; these steps are yours. Every command runs from a shell that already has access to both databases; no URL or secret goes here.

1. Dump production and restore it into a new, empty staging database (`pg_dump --format=custom`, then `pg_restore --no-owner` into the staging database).
2. Deploy the 3.0 server against the staging database with its own env. Apply every server migration up to `0069_original_files` to the copy, never to production. A staging or dev database that already ran the old `0064_book_markup` (before LESE-248 changed it in place) keeps a stray generated column `format_version` that drizzle never removes, because it does not re-run a changed file. Check with `SELECT 1 FROM information_schema.columns WHERE table_name = 'sync_books' AND column_name = 'format_version';` and, if a row comes back, drop it by hand: `ALTER TABLE sync_books DROP COLUMN format_version;` (no table rewrite).
3. Staging env, each one different from production:
   - `BETTER_AUTH_URL` is the staging https origin; it is also the origin server functions accept.
   - `BETTER_AUTH_SECRET` is new, so no production session cookie works on staging.
   - Google and Discord OAuth list the staging origin's `/api/auth/callback/google` and `/api/auth/callback/discord` as redirect URIs.
   - Mail off or redirected: `RESEND_API_KEY` unset, or a key whose sender only reaches you. Copied accounts are real people.
   - Push off: `FIREBASE_SERVICE_ACCOUNT_BASE64` unset, so no copied device gets a notification.
   - `LESEFLUSS_ALLOW_DEV_APP=true` (LESE-134.9). Production keeps it unset.
   - Proxy: `LESEFLUSS_CLIENT_IP_HEADER` and `LESEFLUSS_TRUSTED_PROXY_HOPS` as in the deploy checks below (LESE-230); the staging app port is bound to loopback too.
   - Images and original files: a separate bucket for staging, with its own `S3_*` env (below) and the same CORS rule with the staging origin (LESE-85.5, LESE-353). The production bucket is never written from staging: the sweep would delete images production still names.
   - `ARTICLE_BOOK_FORMAT` as production will have it at release (unset for 3.0).
   - Catalog `COVER_CACHE_DIR` on its own volume, not production's.
4. The staging origin shows it is staging (another host name, `SENTRY_ENVIRONMENT=staging`), so no one mistakes it for production. `SENTRY_ENVIRONMENT` tags server errors only: the web client reads the build-time `VITE_SENTRY_ENVIRONMENT`, so set that in the staging build too, or staging browser errors report as production.
5. Staging's Coolify app tracks the `3.0.0` branch; production's does not.
6. Build the dev app against it (next section). Time migrations `0064` to `0067` on the copy (`0064` rewrites no table; `0066` adds a nullable `markup_bytes` column and a trigger that fills it on insert or markup update, with no rewrite and no backfill, so older rows use the slower size fallback; `0067` adds the page-book columns with a constant default or none, so no rewrite, but its `position_unit` CHECK constraint reads all of `sync_books` once while it holds the table's lock): that is how long the production deploy takes to migrate.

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
- [ ] Open a book in the dev app: it opens in the reader at its saved word. (ac-3)
- [ ] Share a web page to "Lesefluss Dev" and open an EPUB with it from a file manager: each lands in the dev app only. (ac-1)
- [ ] The next release build (`build:aab`) still installs as `app.lesefluss`, named "Lesefluss", against production. (ac-4)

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
- [ ] Page books against older clients: `pnpm --dir apps/capacitor exec vitest run src/services/sync/__tests__/page-book-sync.test.ts` and the `page-book-sync` integration suite in `bash scripts/integration-pg.sh` green. A 2.x client (no `page-books:v1`) never receives a page book and its pushes leave the page fields alone; the 3.0 app pushes no page book to a server without the capability. Device check: the device checklist's 2.x line (LESE-262.29).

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

## One reader

LESE-92.25, LESE-302. 3.0.0 ships one reader for every book.

- [ ] Preconditions done: LESE-92.1 to 92.24, 103.3, 103.7, 103.8, 134.2; LESE-134.3 and 134.4 run; LESE-227. (LESE-92.25)
- [ ] Every book opens in the reader at its saved word; a page book on its saved page. (LESE-92.25, LESE-302.6)
- [ ] Installing a build before 3.0 over a phone that ran 3.0 is not a way back: that build refuses the newer local database (`SchemaTooNewError`) and offers "Update the app or reset local data". After a reset and a new sign-in it pulls the word books at their server positions and never receives a page book (no `page-books:v1`); a fresh install of it behaves the same, as the 2.x cross-check above. (LESE-92.25, LESE-262.28)
- [ ] Play text (`docs/play-store-notes-3.0.0.md`) and the What's new entry in `packages/core/src/changelog.ts` describe the reader as the one reader, with no Labs. (LESE-302.10)

## Release commit

- [ ] Capacitor 8.5.3 in the release; no 2.2.x hotfix. (LESE-228.3)
- [ ] The build sends `book-format:v1` in its sync capabilities (`CLIENT_SYNC_CAPABILITIES`, packages/core). (LESE-85.1)
- [ ] `scripts/release.sh <version>`: bumps VERSION_CODE and VERSION_NAME and the package versions. (LESE-134)
- [ ] Changelog date set in `packages/core/src/changelog.ts` (no placeholder left). (LESE-134)
- [ ] Play text in `docs/play-store-notes-3.0.0.md` matches what ships. (LESE-134)
- [ ] Play data safety declaration still matches the telemetry (Diagnostics, optional).

## Release gate

Run on the tree the release commit section leaves, before you commit it.

- [ ] The full gate green: `pnpm check-types && pnpm -r --filter '!lesefluss' --if-present test && bash scripts/integration-pg.sh`. The release gate runs no type check, unit or integration test.
- [ ] `pnpm --dir apps/capacitor gate:release` green on Linux. (LESE-134.2)
- [ ] CI's `docker-image` job green on the release commit: it builds `apps/web/Dockerfile`, starts it against a throwaway, migrated Postgres and runs `smoke:output --url` against it (a page, the API, an image route through Alpine's musl sharp). (LESE-265, LESE-271)
- [ ] `pnpm --dir apps/capacitor e2e:dbscale` run by hand: a measurement, no part of either gate; compare with the last run.

Its parts, in order: controller case matrix (`vitest run src/reader/position`), position harness, renderer performance (open, fling, decorations, page turn, font change at 1x and 4x, thresholds in `apps/capacitor/e2e/release-gate/thresholds.json`), format fidelity unit, format fidelity Chromium, framed specs (1 fps, one worker, `@lowfps` included), `pnpm e2e` (the new-reader specs included), `pnpm e2e:app`, built server (`apps/web` built, its `.output` copied out of the workspace and started alone on a throwaway Postgres: a page, an API route and an avatar resized by sharp answer 200; LESE-265). A part whose spec filter selects no test fails before it starts.

- [ ] Known red specs: none left, or each one named here with its ticket. (LESE-134.7)
- [ ] After the gate: `pnpm --dir apps/capacitor run sync` before any `cap run` (e2e:app leaves a web build in `dist`).

- [ ] Commit the release (no tag yet: a `v*` tag publishes the APK at once, see Ship). (LESE-134)

## Ship

Server before app: a 2.2 app is safe on a 3.0 server, a 3.0 app pauses on a 2.2 server.

1. [ ] Open a PR from `3.0.0` to `main`: CI and the fidelity workflow run (pushing `3.0.0` alone runs nothing).
2. [ ] CI and fidelity green; merge.
3. [ ] The server env of the deploy checks below set; deploy the catalog, then the web server (it migrates on start).
4. [ ] The deploy checks below pass.
5. [ ] Restore the highlights and glossary entries the 2.2 sync-toggle bug deleted (LESE-248), below: count, then your decision per account. Before any admin tombstone purge and before the Android release.
6. [ ] The Android release below.
7. [ ] Tag `v<version>` on the merged release commit and push the tag: the Release workflow publishes the APK as a GitHub release (`assembleRelease` only, no AAB), so it waits until the server runs 3.0. (LESE-134)
8. [ ] Once 3.0.0 is live on Play: set `LATEST_ANDROID_VERSION=3.0.0` on the server and restart, so 2.2 users get the update nudge.

## Deploy checks

- [ ] `BETTER_AUTH_URL` is the public https origin. Server functions accept it as the caller's origin even when the proxy forwards an internal scheme or host. (LESE-228.1, LESE-230)
- [ ] Rate limits key on the client address the Coolify proxy (Traefik) appends to `x-forwarded-for`, the rightmost entry. `LESEFLUSS_CLIENT_IP_HEADER` and `LESEFLUSS_TRUSTED_PROXY_HOPS` stay unset unless another proxy sits in front: Cloudflare in front means `LESEFLUSS_CLIENT_IP_HEADER=cf-connecting-ip`, and only while the origin is reachable through Cloudflare alone. (LESE-228, LESE-230)
- [ ] The app port is reachable only through the Coolify proxy: no host port published for the container on a public interface (Coolify's "Ports Mappings" empty; docker-compose.yml binds 127.0.0.1 only), and `curl -m 5 http://<server-ip>:3000/` from outside the server fails. A client that reaches the app directly writes its own `x-forwarded-for` and picks its rate-limit bucket. Coolify's Traefik is 2.11.9 / 3.1.3 or newer: older ones let a client strip `x-forwarded-for` through the `Connection` header (CVE-2024-45410). (LESE-230)
- [ ] After deploy: on two networks (home wifi and phone data), sign in with a wrong password four times quickly on the first; the fourth answers "too many requests", and a wrong password on the second still answers "invalid". The server log shows neither `[rate-limit] request without a trusted client address` nor better-auth's "could not determine a client IP" warning. Signed in on https://lesefluss.app, navigating between pages sends `_serverFn` requests that answer 200, none 403 (DevTools, Network). Browsers send `Sec-Fetch-Site`, which passes before the origin is compared, so this shows server functions work, not that `BETTER_AUTH_URL` is right. That is checked from a terminal: `curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Origin: https://evil.example' https://lesefluss.app/_serverFn/x` answers 403, and the same call with `Origin: https://lesefluss.app` answers anything but 403. (LESE-230)
- [ ] Catalog `COVER_CACHE_DIR` points at a mounted volume; unset, covers are lost on every redeploy. (LESE-109)
- [ ] Piano pieces (LESE-435.3): the pieces are in the catalog image (`apps/catalog/music/`), so the catalog is deployed before any client that names them. After the deploy, each of the five pieces answers with its own hash (five lines `ok`, at most 30 requests a minute per address), and the startup log has no `[music]` line:
  `for h in 97738d68e663d5581bb6da6232933374152ca4b98d049b7c20d65e3150511a3a 12edae1cd2707214939ae5c43d82bca693d6521e9952743f1b23abca0d5fba22 35b838b51505122805688ae470b8386164be8bf2c9912bcb1926ccfc53b5cc10 78829953df1d835baac362a8ef80532a7c30b9cbb19614b99a977af6a2565d94 1e3144d744cc85508030230f843c7ba0ff9759d12d626a843b25a021a2dc6b01; do [ "$(curl -sf "https://<catalog host>/music/$h.mp3" | sha256sum | cut -d' ' -f1)" = "$h" ] && echo "ok $h" || echo "FAIL $h"; done`
  `CATALOG_ALLOWED_ORIGINS` stays unchanged: `/music` allows every origin itself. The server's traffic allowance has room: 1,000 full downloads of the five pieces are about 16 GB. Shipping without piano is `IS_PIANO_ON = false` in `apps/capacitor/src/services/ambience/pieces.ts`; this item is then skipped. `/music/index.json` lists the five files and, under `withdrawn`, only pieces withdrawn on purpose.
- [ ] `ARTICLE_BOOK_FORMAT` unset or off for 3.0: clients before 3.0 never receive book-format articles. Turn it on in a later release. (LESE-85.8)
- [ ] Every server migration up to `0069_original_files` applied: the web container runs them on start, so the deploy is the migration. There is no down migration: if the deploy goes wrong, roll forward with a fix, never back to the 2.2 image. (LESE-85, LESE-85.5)
- [ ] `LESEFLUSS_LEGACY_MOBILE_TOKEN` unset. Unset keeps the released 2.2 app's browser sign-in (email in the browser, Google, Discord) working: 2.2 sends no PKCE challenge and gets a session token from a fresh session, behind the same confirm gate as 3.0; the server logs `mobile-callback: legacy token hand-over` for each one. Set it to `off` only once 2.2 is no longer in use; 2.2's in-app password and device-code sign-in do not use this path. (LESE-249)
- [ ] Sign-in hand-over facts for the rollout (LESE-249): the server goes out before the app, because the 3.0 app refuses a callback that carries a token instead of a single-use code; a sign-in that did not start in the app's own browser tab (another web page sent the browser there) shows one confirm tap, "Sign in to the Lesefluss app?", and the app's own flows should not (a device check in the device checklist); an app installed on the phone that claims `lesefluss://` could still start its own sign-in; LESE-272 closes that with the App Link `/auth/app-callback`, so the website with that page deploys before any app build with LESE-272, and `PLAY_APP_SIGNING_SHA256` must be set in production or the Play build's sign-in cannot return (`adb shell pm get-app-links app.lesefluss` shows lesefluss.app verified).
- [ ] better-auth advisories: decision recorded. (LESE-228)
- [ ] Object store (LESE-353): a private Hetzner Object Storage bucket, and in Coolify `S3_ENDPOINT` (e.g. `https://fsn1.your-objectstorage.com`, scheme and host only), `S3_REGION` (e.g. `fsn1`), `S3_BUCKET` (no dots while virtual: the store's certificate covers one label), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and optionally `S3_ADDRESSING` (`virtual`, the default, or `path`) and `S3_CHECKSUMS` (`server`, the default, or `sha256` for a store that checks part checksums; Hetzner does not). Mark `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` and `S3_ADDRESSING` as build variables too (the Dockerfile takes them as build args; the keys stay runtime only): the /app CSP is fixed at build and allows exactly the bucket's host (`https://<bucket>.<endpoint host>` when virtual), so a build without them blocks every presigned PUT and GET. Without all five the server starts and the store routes answer 503; books sync without their figures. The old `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` still work while no `S3_*` is set. The server log line `[storage] object store off: …` names a missing or malformed variable, never its value.
- [ ] Bucket CORS: GET and PUT with the headers `Content-Type` and `x-amz-checksum-sha256` from `https://lesefluss.app`, `https://localhost` and `capacitor://localhost` (every part PUT of `/api/sync/originals/*` carries the checksum header; without it the preflight fails). Checked in as `apps/web/s3-cors.json` (S3 API) and `apps/web/r2-cors.json` (wrangler, R2 only):
  `aws s3api put-bucket-cors --endpoint-url "$S3_ENDPOINT" --bucket "$S3_BUCKET" --cors-configuration file://apps/web/s3-cors.json`
  ```json
  {"CORSRules":[{"AllowedOrigins":["https://lesefluss.app","https://localhost","capacitor://localhost"],"AllowedMethods":["GET","PUT"],"AllowedHeaders":["Content-Type","x-amz-checksum-sha256"],"MaxAgeSeconds":3600}]}
  ```
- [ ] Bucket lifecycle, checked in as `apps/web/s3-lifecycle.json`: abort incomplete multipart uploads one day after they start (the sweep aborts every expired reservation's upload; the rule only catches one whose abort failed, LESE-264.3), and delete objects under `uploads/` one day after creation (the server moves a finished image upload to `blobs/` and sweeps expired ones; the rule only catches a staged object whose removal failed or that was PUT after its sweep, LESE-85.5, LESE-246):
  `aws s3api put-bucket-lifecycle-configuration --endpoint-url "$S3_ENDPOINT" --bucket "$S3_BUCKET" --lifecycle-configuration file://apps/web/s3-lifecycle.json`
  ```json
  {"Rules":[{"ID":"abort-incomplete-multipart","Status":"Enabled","Filter":{"Prefix":""},"AbortIncompleteMultipartUpload":{"DaysAfterInitiation":1}},{"ID":"expire-staged-uploads","Status":"Enabled","Filter":{"Prefix":"uploads/"},"Expiration":{"Days":1}}]}
  ```
  Read both back (`get-bucket-cors`, `get-bucket-lifecycle-configuration`); the probe below does not check lifecycle rules.
- [ ] Probe the bucket before deploy, from a shell with the five `S3_*` set (it prints yes/no per feature and the `S3_CHECKSUMS` to use, never an env value or a response body, and removes what it wrote under `lesefluss-probe/`):
  `node --experimental-strip-types --no-warnings apps/web/scripts/s3-probe.mjs --origin https://lesefluss.app`
  Every line `yes`, exit code 0. If only the checksum lines say `no`, keep the default `S3_CHECKSUMS=server` (Hetzner, probed 2026-12-04): parts then go up without checksum headers and complete streams the object once to hash every 8 MiB part against the reservation. If a CORS line says `no`, fix the rule above. (LESE-353, LESE-264.3)
- [ ] Catalog CORS: `CATALOG_ALLOWED_ORIGINS` on the catalog lists every origin that calls it from a browser, comma-separated: the website (`https://lesefluss.app`), the Android app (`https://localhost`), iOS (`capacitor://localhost`) and the desktop app (`app://localhost`). A missing one shows Explore as "Couldn't connect" in that app only.
- [ ] Desktop builds: the repository variable `LESEFLUSS_STORAGE_ORIGIN` holds the bucket's origin (the same `https://<bucket>.<endpoint host>`); the release workflow passes it to the desktop build, whose CSP allows only that host. Unset, the desktop app cannot reach synced images or original files. (LESE-353)
- [ ] After deploy, watch `POST /api/sync/blobs/prepare` for 404 and 429 answers in the access log. (LESE-85.5)
- [ ] Against the real bucket once: delete a page book whose file is synced, then Stop syncing another in Settings › Cloud storage, and check both objects are gone from `originals/<userId>/` and the usage line drops by their size; the book that was only stopped stays readable on the device that has its file. (LESE-264.6)

## Highlight and glossary restore

LESE-248. Before the fix, a 2.2 app with a highlight or glossary sync toggle turned off pushed an empty list, and the server tombstoned every highlight or every glossary entry of that account (other paths deleted the rows of a held-back book the same way). The fixed server ignores those pushes, but rows already tombstoned stay deleted. Nothing restores them automatically: the count is read-only, and each restore is your decision for one account. No agent has run any of this against production or staging; these steps are yours, from a shell that already has access (no URL or secret here).

Order:

1. [ ] Rehearse every statement below on a staging dump first (Staging copy above), restored rows checked in the dev build after a pull.
2. [ ] After the fixed 3.0 server is deployed and the deploy checks pass, never before: on the old server a device's next push deletes the restored rows again.
3. [ ] Before any admin tombstone purge (`apps/web/src/lib/sync-tombstone-purge.ts`): the purge hard-deletes highlight tombstones (and tombstoned books), and no query brings a purged row back. Glossary tombstones are never purged. If a purge already ran since 2.2, the highlights tombstoned before it are gone.
4. [ ] Before the Android release (Ship step 6), so only 2.2 apps and dogfood devices push in between.

A burst is many rows of one account tombstoned by the same statement: every write stamps `updated_at` once per statement, so the rows share it. The threshold 5 is a guess; compare the counts at 2, 5 and 20 before you choose one.

### Count, read-only

```sql
BEGIN READ ONLY;
SHOW timezone;
SELECT 'highlights' AS kind, count(*) AS bursts, sum(n) AS rows_upper_bound
FROM (SELECT user_id, updated_at, count(*) AS n FROM sync_highlights
      WHERE deleted GROUP BY 1, 2 HAVING count(*) >= 5) b
UNION ALL
SELECT 'glossary', count(*), sum(n)
FROM (SELECT user_id, updated_at, count(*) AS n FROM sync_glossary_entries
      WHERE deleted GROUP BY 1, 2 HAVING count(*) >= 5) b;
-- Per account, only rows the restore below would bring back (their book is live):
SELECT h.user_id, count(*) AS restorable_highlights
FROM sync_highlights h
WHERE h.deleted
  AND (h.user_id, h.updated_at) IN (SELECT user_id, updated_at FROM sync_highlights
                                    WHERE deleted GROUP BY 1, 2 HAVING count(*) >= 5)
  AND EXISTS (SELECT 1 FROM sync_books k WHERE k.user_id = h.user_id
              AND k.book_id = h.book_id AND NOT k.deleted)
GROUP BY 1 ORDER BY 2 DESC;
SELECT e.user_id, count(*) AS restorable_glossary
FROM sync_glossary_entries e
WHERE e.deleted
  AND (e.user_id, e.updated_at) IN (SELECT user_id, updated_at FROM sync_glossary_entries
                                    WHERE deleted GROUP BY 1, 2 HAVING count(*) >= 5)
  AND (e.book_id IS NULL OR EXISTS (SELECT 1 FROM sync_books k WHERE k.user_id = e.user_id
                                    AND k.book_id = e.book_id AND NOT k.deleted))
GROUP BY 1 ORDER BY 2 DESC;
ROLLBACK;
```

The first result is an upper bound, never the number the restore changes: a moderation takedown (`apps/web/src/lib/moderation/takedown.ts`) also tombstones a book's highlights in one statement, and those bursts count there. The per-account results leave them out, because a taken-down book is tombstoned too. They print account ids and counts only, no text.

- [ ] Counts recorded on LESE-248, at the threshold you chose.

### Restore, one account at a time (your manual step)

Only for an account you decided to restore. A user who really deleted 5 or more highlights in one sync gets them back too; "data is never lost" accepts that, but know it before you run it. Replace `<account id>` in all four places, then:

```sql
BEGIN;
-- updated_at is timestamp without time zone and the app writes UTC: never a bare now(),
-- which converts by the session's TimeZone.
UPDATE sync_highlights h SET deleted = false, updated_at = now() AT TIME ZONE 'UTC'
WHERE h.user_id = '<account id>' AND h.deleted
  AND (h.user_id, h.updated_at) IN (SELECT user_id, updated_at FROM sync_highlights
                                    WHERE deleted AND user_id = '<account id>'
                                    GROUP BY 1, 2 HAVING count(*) >= 5)
  AND EXISTS (SELECT 1 FROM sync_books k WHERE k.user_id = h.user_id
              AND k.book_id = h.book_id AND NOT k.deleted);
UPDATE sync_glossary_entries e SET deleted = false, updated_at = now() AT TIME ZONE 'UTC'
WHERE e.user_id = '<account id>' AND e.deleted
  AND (e.user_id, e.updated_at) IN (SELECT user_id, updated_at FROM sync_glossary_entries
                                    WHERE deleted AND user_id = '<account id>'
                                    GROUP BY 1, 2 HAVING count(*) >= 5)
  AND (e.book_id IS NULL OR EXISTS (SELECT 1 FROM sync_books k WHERE k.user_id = e.user_id
                                    AND k.book_id = e.book_id AND NOT k.deleted));
-- Each UPDATE count must equal that account's line of the per-account count; else ROLLBACK.
COMMIT;
```

The new `updated_at` makes each device's next pull bring the rows back. Caveat: any device with that toggle on, 2.2 or 3.0, that pushes before its next pull sends its list without the restored rows, and the server tombstones them again on the books that list names (the absence pass has no as-of time guard). After the fixed server has been live a while, most devices have pulled once, so this is less likely; run the per-account count again a day later, and if rows were tombstoned again, run the restore once more.

- [ ] Each restored account and its row counts recorded on LESE-248.

## Android release

- [ ] The Play AAB: `pnpm --dir apps/capacitor build:aab` locally on the release commit, then upload it to the internal track. Its versionCode comes from `release.sh` (`.env.deploy`); the workflow computes MAJOR*10000+MINOR*100+PATCH for the APK, so the two differ. Play takes only the AAB's.
- [ ] From the internal track: R8 smoke test, the Pixel section of the device checklist, the 2.x update line of the version cross-checks.
- [ ] Promote to production.

## Open user decisions

- [ ] Every open review-brief decision on LESE-109, 134.1, 134.5, 134.6 and 134.7 answered. (LESE-134)
