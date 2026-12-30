---
title: 'Reader position: save-on-intent design (reference) — part 3'
type: specification
created_date: '2026-10-26 03:15'
tags:
  - reader
  - position
  - TASK-206
---
> Status (2026-10-26): REFERENCE ONLY, not scheduled. Owner chose targeted fixes for the 6 confirmed position bugs (TASK-206 subtasks) instead of this full refactor. Reviewed over 3 rounds by independent agents.
> Part 3 of 4. Parts: part 1 (§1-6: problem, decisions, architecture, register, writer, gate), part 2 (§7-13: intent, non-intent, page mode, owners, externals, lifecycle, durability), part 3 (§14-17: content changes, constants, guard removal, case matrix), part 4 (§18-23: harness, telemetry, alternatives, subtasks, risks, review response).
> Since LESE-302: `BookReader` and `pages/reader/position` below name the classic reader, which is gone; `apps/capacitor/src/reader/position/` implements these rules.


## 14. Content and index changes

### 14.1 Fingerprint (exact) [A7]

`fingerprint = \`${wordIndex.wordCount}:${utf8ByteLength(content)}\``, using the WordIndex and content the gate has loaded. There is no new column.

### 14.2 Rules

- **Pull and reconcile rows are always in local units** (§4.3), so they carry the gate's fingerprint.
- **The native record** carries its session's fingerprint. On a mismatch at apply time, `nativeRecord` scales: `scaleWord(word, recordWc, localWc)`.
- **A pending external with a mismatched fingerprint** waits until the next remap or index reload. At **flush** it is scaled instead, so nothing is held without bound [M3].
- **The seed clamp** is in §6.2.

### 14.3 Swap writers (serial chapter refresh, `attach-original.ts`, re-import) [M5]

1. `await writer.beginSwap(bookId)`. This sets the per-book **swap lock** and then drains. While the lock is held, every `persist` for the book is held in `queued`, **never started**, even when nothing is in flight. This covers persists the gate makes after the drain resolves but before the unit commits, which are still in old units.
2. Compute `map(oldWord) → newWord`:
   - **identical bytes** (a tokenizer change only): `newIndex.wordOf(oldIndex.byteOf(w))`;
   - **shifted bytes:** a text anchor. Take the six normalised words from `w` in the old text, search the new text within ±10 % of the proportional byte position, and use the closest match. With no match, fall back to the proportional position and log `position_remap_fallback`.
3. In **one `runUnit`** (explicit BEGIN/COMMIT, §4.1), write the new content with `writeLongText` and the remapped position with the `writePositionCas` statements (`rev = stampFor(now)`, `stampFinished:false`).
4. Synchronously after the commit, `writer.endSwap(bookId, map, fp)`:
   - maps `acked` and `queued` through `map`;
   - re-stamps `queued.rev = max(queued.rev, maxSeenRev + 1)`;
   - emits `remapped`, which reaches `gate.remap` for an open reader in the same tick;
   - releases the lock and only then starts `queued`.
   - If the unit fails, `endSwap(bookId, identity)` releases the lock without mapping.

No old-unit write can land after the swap. In-flight writes were drained, and writes requested during the swap are remapped before they start.

---

## 15. Constants

| Name | Value | Used by |
|---|---|---|
| `TOUCH_SLOP_PX` | 8 | window going live, read-aloud detach |
| `MOVE_PX` | 4 | content check |
| `TOP_EDGE_SLACK_PX` | 2 | the classic reader's; gone with it (LESE-302), the scroll layout uses `KEPT_LINE_ABOVE_EDGE` |
| `KEPT_LINE_ABOVE_EDGE` | ½ the word's line box | `scroll-layout.ts`: the settle's half-below check and `offsetInView`; how far above the top edge the settled line may start: the settle takes the first word whose box is at least half below the edge. A relayout keeps a kept offset while it is less than the new box's height above the edge, so one size, font or spacing step keeps it (N1d, LESE-333) |
| `STRIP_BROWSE_SCREENS` | 5 screens, at faster than 1 screen per second; a rest before a step counts for at most 1.25 s, so one step after any rest reads at most 1.25 screens (LESE-342: a medium fling of ~2 screens every 5.6 s read as reading and finished a comic) | a page book's strip browses a move this fast and far, as text does (C9x, LESE-334). Measured in screens (the px scrolled at fit over the viewport's height), not pages (LESE-339): a webtoon cut into short slices crosses several pages per screen read, and a reader of it never browses. The pace is twice a fast reader of tall pages (a screen in 2 s); the rest cap keeps a long look on one panel from letting the next fling pass as reading, and a fling past more than a screen and a quarter passes panels that never rested on screen (text has none: its break-even rest is 100 s). Measured at fit, so zoom does not change it; page sizes landing late move no place, so they move no pace either |
| `QUIET_FRAMES` | 2 frames | own debounce, release quiet, tail (each together with its ms minimum) |
| `SETTLE_FRAMES` | 3 frames | aiming-phase end, fine-scroll stability, post-open hold quiet (layout signature unchanged) |
| `RELEASE_QUIET_MS` | 200 (minimum) | close with no scroll after release; armed close |
| `OWN_DEBOUNCE_MS` | 150 (minimum) | close detector without native `scrollend` |
| `TAIL_MS` | 150 (minimum; re-check against the 206.1 mid-fling `scrollend` measurement) | deferred commit, tail reopen |
| `MAX_IDLE_LIVE_MS` | 3000 and ≥ 5 frames | close (nothing pressed) / checkpoint (pressed) |
| `CHECKPOINT_MS` | 10000 | checkpoint during a long live window |
| `AIM_SETTLE_MS` | 300 (minimum) | aiming-phase end, foreign suppression (with `SETTLE_FRAMES`) |
| `AIM_PHASE_CAP_MS` | 10000 (cap) | aiming phase gives up, logged |
| `FINE_SCROLL_CAP_MS` | 5000 (cap) | fine-scroll stability gives up, logged |
| `MAX_AIMS` | 5 | per aiming phase |
| `FOREIGN_MOVE_VH` | 0.5 | foreign backstop |
| `CONFLICT_LOOP_CAP` | 3 | writer |
| `POSITION_WRITE_TIMEOUT_MS` | 8000 (existing) | watchdog |
| `RECONCILE_TIMEOUT_MS` | 8000 | app-start reconcile |
| `PERSIST_CADENCE_MS` | 2000 (existing) | RSVP / read-aloud `persistDue`, `followHeld` |
| `NATIVE_TTS_RECORD_MS` | 5000 | native record cadence |
| `TAKEOVER_STEAL_MS` | 3000 | web steal |
| `STEAL_SETTLE_MS` | 1000 | web new holder waits before opening the DB |
| `TOAST_MS` | 10000 | adopt / go-there / auto-commit toasts |

---

## 16. Guard removal (206.17)

| Guard (symbol) | Fate | Replaced by / reason |
|---|---|---|
| `suppressNextScrollEndRef` | removed | Non-intent scroll ends never save. |
| `suppressScrollHighlightClearRef` | replaced | The highlight clears when a window goes live. |
| `jumpScrolledRef`, `clearIfJumpDidNotScroll` | removed | No suppress flags left to leak. |
| `hasLandedRef`, `hideUntilLanded` | kept | Visual skeleton. |
| `didInitialScrollRef` | kept | One-shot initial landing. |
| `initialSettledRef`, `isInitialScrollReady` | kept | Reveal, and the gate for windows (E2). |
| `INIT_SETTLE_COOLDOWN_MS` | removed | Straggler settles are non-intent; the 206.2 post-open hold supersedes it first. |
| `MIN_SETTLE_SCROLL_PX` offset `hasMoved` | replaced | The content check (§8.2): shipped in 206.2, then moved into window close. |
| End-of-book rule (TASK-174) | kept, moved | Window-close commit. |
| `isCoarserThanLast` | display only | Ticks don't touch the position. |
| `JUMP_SETTLE_GUARD_MS`, `lastJumpAtRef` (all modes, read-aloud detach) | removed | Jumps commit their target; detach is on live input. The e2e helper `waitPastJumpGuard` goes too. |
| `userMovedRef` | replaced | `dirty`. |
| `seededWordRef`, `position_flush_skipped` | removed | Unreachable; a DEV assertion takes their place. |
| Pending localStorage | kept | Durability: rev-based, conditional clear, plus the Android mirror. |
| `persistedWordRef` skip | replaced | I2 against `ack`. |
| `settledWordRef` restore | removed | No tick pollution left to undo. |
| `didSeedOffsetsRef`, reset-before-seed ordering | replaced | Render-time gate. |
| `readerModeRef` early set, RSVP report drop | replaced | Owner tokens. |
| Browse `isBrowsing` checks, `BrowseController` | replaced / absorbed | `held`; the detectors run in the gate (`browse-detector.ts` stays pure). |
| Read-aloud ownership rules | replaced | §10.3. |
| TASK-205.8 hold (`use-relayout-anchor`) | generalised | Aiming phases (`use-view-anchor`); `isPending` no longer gates saves. |
| Fine-scroll timers | replaced | Frame-counted stability (`SETTLE_FRAMES` in rAF, `FINE_SCROLL_CAP_MS`); the 50 ms `setTimeout` sampling caused the 1 fps drift. |
| RSVP / read-aloud 2 s throttle | kept | The `persistDue` cadence. |
| Read-aloud `MOVE_DEBOUNCE_MS` | kept | Voice only; the target is noted at once. |
| Write watchdog, failure toast | kept | In the writer. |
| BLE echo guard | kept | Protocol level. |
| Page `layoutKey` lander | kept, extended | Chunk-width trigger, figure hint. |
| Page `settleOnLandRef` | kept | Cleared by jumps. |
| `metadata_updated_at` split, `<BookReader key={id}>` | kept | Orthogonal. |
| RSVP engine `pagehide` flush | removed | The reader flush covers it. |
| virtua `onScrollEnd` as the save trigger | removed | Our own close detector. |

---

## 17. Case matrix

**Test types:**
- U: a pure gate, writer, window-reducer or SQL unit test;
- H: a hook test;
- E: dev e2e (Desktop Chrome);
- Ex: E with forced non-intent injectors;
- E-1fps: E in the 1 fps BeginFrameControl lane (§18.1);
- ET: E with the touch project;
- EA: the e2e-app lane;
- D: the device lane, scripted, or manual where marked.

**Red?** (as of 206.3):
- seen: reproduced;
- exp: expected from the code;
- green: a regression guard;
- ?: learned in 206.1-206.3.

**Owner:** the subtask that turns the row green. **206.17 additionally requires every row green with no `knownBug` left** [A8].

Every E spec ends with an exact assertion on the save log (source and word).

### Lifecycle
| ID | Scenario | Expected | Test | Red | Owner |
|---|---|---|---|---|---|
| L1 | Open at 0 / span-less heading first / a cover above word 0 (scroll: view at the book's very top) | no persist | E | exp | 206.6b |
| L2 | Reopen at depth ×5 at **1 fps (BeginFrameControl lane)**, uniform fixture plus the novel fixture as a variant (in-app back and `page.goto`) | DB word and save count unchanged; top line = saved ±2 px | E-1fps, D, real Chrome | seen (1 fps, real Chrome) | 206.2 (save), 206.8 (windows) |
| L2n | The same at normal frame rate | unchanged | E | green | 206.2 |
| L2p | Same in page mode | unchanged | Ex | ? | 206.11 |
| L3 | Reopen near the end | unchanged; no chase | E | green | 206.9 |
| L5 | Forced remount during a route transition | no persist from the transient mount | E | ? | 206.10 |
| L5b | Re-entry with a cached TanStack match (stale loader row) | seed = max-by-rev; view on the latest | E | exp | 206.6b |
| L5c | A newer row this device wrote outside the session: a book-detail chapter pick within the grace period (also while the session's last save is still in flight), or the fresh row after a stale cached seed | newer than every save the session started, it follows another device's rules without a toast: a reader whose word is the one it last handed to its writer (queued, or adopted, included) adopts it, browsing or not (the browse ends there), and a save still waiting behind a stalled write gives way; one that moved since, or plays RSVP or the voice, keeps its word and saves it on that row's revision. The session's own rows echoed back, and older rows of this device, move nothing; "newer" follows a push that lowered the session's newest stamp, and the session's lowered rows stay its own; a waiting paired-device move gives way to it | U | exp | LESE-250 |
| L6 | Unmount within 100 ms of a wheel burst / mid-fling | top word at close, word-precise | E, ET | exp | 206.10 |
| L6b | Unmount under `<Activity mode="hidden">`, show, unmount | fallback used; re-armed | H, E | ? | 206.10 |
| L7 | Leave without moving ×3 | zero writes; `updatedAt` unchanged | E | exp | 206.6a |
| L8 | Leave during landing (< 500 ms) | zero writes | E | ? | 206.10 |
| L9 | pagehide / hidden / pause in any order, repeated | dirty → one write; clean → none | E | partial | 206.10 |
| L10 | Hidden ×5 without moving | zero writes | E | exp | 206.6a |
| L10b | Freeze → reopen (if feasible headless, per 206.1) | last intent | E | ? | 206.10 |
| L11 | Write abandoned → reopen | recovered once | U, E | green | 206.6b |
| L11b | A in flight, B queued, A applies, B abandoned | B recovered | U | exp | 206.6a |
| L11c | Abandoned write, then a lastRead-only write (the sync lastRead backfill) | still recovered: a stamped entry's position revision is compared with the row's, never its time with `lastRead` (an unstamped one, from the legacy teardown or the Quick RSVP window, still falls back to its time); never recovered over a row at or above its revision; `commitChapter` stamps none (N16, §11.4), so a chapter fetch never outranks it | U, E | exp | 206.6b |
| L11d | Back within write latency after two commits, quick reopen | seeds the second; DB = second | U, E | exp | 206.6b |
| L11e | ABA: acked A, B in flight, commit A | A written after B | U | exp | 206.6a |
| L11f | Reader closed; queued write conflicts with a newer row | row stands; queued dropped (E3) | U | exp | 206.5 |
| L11g | No gate; `queued.rev > row.rev` after a conflict | queued written | U | exp | 206.5 |
| L11h | A save queued behind a stalled write, then a kill | the queued save reaches the pending entry at once, with its read stamp; a fresh process recovers it | U | exp | LESE-250 |
| L12 | Serial chapter switch | correct on both sides | E | ? | 206.10 |
| L13 | Recovered pending + warm cache | view on the recovered word | E | exp | 206.6b |
| L14 | Same-session reopen right after back | seed = flushed word | E | ? | 206.6b |
| L15 | Fast Refresh while reading (DEV) | gate revived | manual dev | ? | 206.10 |
| L16 | Force-stop at 0.3/1/3/6 s after a commit; `am kill`; memory pressure; with a long write queued | relaunch seeds the last intent | D | ? | 206.14 |
| L16b | Wedged write past the watchdog, then a new commit | no second write starts; reconcile on restart | U, D | exp | 206.5 (U), 206.14 (D) |
| L17 | iOS Safari back-swipe mid-scroll (web build) | touchcancel releases; flush commits | manual | ? | 206.8 |
| L18 | Unmount with `pendingExternal` set | the flush evaluates it (rules 1, 2, 4-6) first | U, E | exp | 206.10 |
| L19 | App start with mirror/pending entries for unopened books | reconciled before the first push | U, E (web), D | exp | 206.10 (web), 206.14 (D) |
| L19b | Stale entry + newer DB row | the row stands; entry cleared; not resurrected next start | U, E | exp | 206.10 |
| L19c | Entry for a hard-deleted book | `missing`: cleared | U | exp | 206.10 |
| L19d | Reconcile wedged | `positionsReady` resolves after the timeout; entries kept; app usable | U, E | exp | 206.10 |
| L19e | BLE notify during startup reconcile | BLE waits for `positionsReady` | U | exp | 206.10 |
| L19f | `resetAppData` | mirror and pending cleared | U | exp | 206.14 |
| L20 | `writePositionCas`: applied / conflict / equal rev / missing / `finished_at` never written (LESE-327) / `last_read` | as specified | U (SQLite), E (jeep), D | exp | 206.5 |
| L21 | Pull merge: stale snapshot vs a newer local row; wc mismatch scaled; metadata independent | as specified | U, E | exp | 206.5 |
| L22 | `runUnit` nested `enqueueWrite` | throws in DEV / reports; no deadlock | U | exp | 206.5 |

### Mode switches
| ID | Scenario | Expected | Test | Red | Owner |
|---|---|---|---|---|---|
| M1 | scroll → RSVP → scroll | RSVP starts at the intent; returns at RSVP's last word | E | green | 206.12 |
| M2 | Leave RSVP via a jump | target, browsed | E | green | 206.12 |
| M3 | RSVP toggle within 200 ms of open | intent = seed, never 0 | E | ? | 206.12 |
| M4 | Pagination toggle after a scroll | word-precise | E | exp | 206.6a |
| M5 | Back while RSVP is playing | freshest word persisted and pushed | E | exp | 206.12 |
| M6 | Late RsvpView report after exit | dropped | U, E | green | 206.12 |
| M7 | RSVP or Listen entered while browsing | browse released; persisted from the browsed spot | U, E | exp | 206.12 |
| M8 | View swap mid-fling (sync `paginationStyle`, e-ink toggle) | ScrollView cleanup commits its window | E | exp | 206.10 |
| M9 | Listen started mid-window; scroll after stop | pre-Listen window committed under view; post-stop scroll accepted | U, E | exp | 206.15 |
| M10 | Owner returns to view after RSVP / read-aloud; view commits accepted (mounted token) | accepted | U | exp | 206.12 |

### Intent inputs (must save; real input only)
| ID | Scenario | Expected | Test | Red | Owner |
|---|---|---|---|---|---|
| I1 | Wheel burst + smooth tail | one commit at rest | E | green | 206.8 |
| I2 | Touch fling (`dispatchTouchEvent`) | one commit after momentum | ET | ? | 206.8 |
| I2b | Drag, hold 500 ms, lift | commit at the quiet timer | ET | ? | 206.8 |
| I2c | Fling + 200 ms stall (CPU ×4) | exactly one commit at rest | ET | ? | 206.8 |
| I2d | touchcancel mid-fling | closes; one commit | ET | exp | 206.8 |
| I2e | Tap stops a fling | stopped spot committed | ET | exp | 206.8 |
| I2f | Fling, stop, fling | final rest committed | ET | ? | 206.8 |
| I2g | Flick with no touchmove | commit | ET, D | exp | 206.8 |
| I2h | Real 1-3 s fling (Pixel) | one commit at rest | D | ? | 206.8 |
| I2i | Finger rests > 3 s mid-drag, then drags | one window; commit at rest (with a checkpoint) | ET, U | exp | 206.8 |
| I2j | Touch-type `pointercancel` at pan start | ignored | U, ET | exp | 206.8 |
| I2k | Compositor flick during a stall | committed (baseline = anchor) | ET | ? | 206.8 |
| I2l | Native `scrollend` mid-fling after compensation (206.1 measurement) | one commit at rest | D, real Chrome | ? | 206.8 |
| I2m | Stuck press: missed touchend / scrollbar drag without mouseup | checkpoint commit within `MAX_IDLE_LIVE_MS` | U, E | exp | 206.8 |
| I2n | Lost touchend before the next touch; one touchcancel for two touches; a finger resting on a bar; a blur or hidden page with a finger down | presses follow the fingers that touched the view, by identifier, a reused identifier one finger; a finger elsewhere is no press; the next rest saves | U | exp | LESE-250 |
| I2o | Layout swap or remount with a finger down, also a double mount attaching over a view still attached | the press goes with the view; the new view's next rest saves | U, E | exp | LESE-250 |
| I2p | No native `scrollend` (Safari before 26.2) | own close detector for user scrolls, `OWN_DEBOUNCE_MS` then `QUIET_FRAMES`: one end per scroll, none under a finger, so the rest saves and the sections above load. The layout's own scrolls get no end there: their aim lingers until the next input | U, E | exp | LESE-250 |
| I2q | Flings stacked fast (scroll layout): the layout mounts further ahead while the speed is high, at idle back to the base reach | reach widens only while scrolling fast, never at idle, and the layout's own scrolls count no speed; the momentum itself is a device check (device-checklist, LESE-275) | U | exp | LESE-275 |
| I3 | Scroll keys | commit per rest | E | ? | 206.8 |
| I3b | Non-scroll key during a compensation | no window, no commit | E | ? | 206.8 |
| I3c | Keys / wheel / touch during a jump's or a Go there's landing, scroll + page | the input wins, the view never returns to the target: after a jump (contents, search, link) it browses as I17; after Go there (a committing navigate) the target, then the word at rest is saved | E | exp | 206.8 |
| I3d | Page mode: volume / arrow keys | commit per turn | E | green | 206.11 |
| I3e | Page mode: horizontal swipe (thresholds: 8 px axis lock, 40 px flick), vertical drag, a drag after a long press | a swipe is a user turn: commit per turn, fast turns over 2000 words browse as I17; a vertical drag or a long-press drag turns nothing and saves nothing | E, U | exp | LESE-252 |
| I4 | Scrollbar drag (desktop) | not reachable in the reader: its scroll view draws no scrollbar on Android or the web (LESE-275, the user's ruling), so the harness checks the gutter is 0 with classic scrollbars on | E | exp | LESE-279 |
| I4b | Dropped pointerup after a mouse press (a scrollbar drag before LESE-275; now a text press with a wheel scroll) | release via `buttons === 0`, or checkpoint; the scroll's word is saved at rest | U, E | exp | LESE-279 |
| I4c | Middle-click autoscroll started on text | commit | E / manual | exp | 206.8 |
| I4d | Mouse selection drag held past the top or bottom edge (scroll layout) | the reader's own selection (LESE-274) blocks the browser's, so the reader scrolls the view itself while the button holds at the edge, and the selection extends; the scroll is the user's: the word at rest is saved, no pull back (E). A scroll during a mouse press that gets no scrollend after the release still ends once quiet (U) | U, E | exp | LESE-280 |
| I5 | Word tap | tapped word, its line stays where it is: no scroll (part 2 §7.2) | U, E | ? | 206.6a |
| I5b | Word tap while browsing | moves only the browsed spot: no save, Back returns, Read from here saves the tapped word; the bar shows | U | exp | LESE-250 |
| I5c | Desktop click in the margin beside the column, level with a line | no word (the caret APIs snap to the line's text): no save; the bar shows. A press within a word space beside a word, or half the line gap above or below it, still hits it | U, E | seen | LESE-250 |
| I6 | TOC jump to a chapter heading (Morning Star "Chapter 22") | heading item at the top ±2 px after 3 s; the jump browses and saves nothing; Read from here = chapter's first rendered word | E, real Chrome | seen | 206.9 (landing), 206.6c (read-from-here word) |
| I6d | A search, contents or link jump in scroll layout, or a jump in a PDF or comic's scroll strip, while the browse strip shows | the heading item, the word's line or the page's top lands just below the strip, not under it (a search hit's word inside a paragraph one line lower, so the line before it shows as context, LESE-416.1), also a title image opening a chapter the jump mounts alone (the chapter before is mounted to make room, LESE-343); the kept and saved word is the jump's, so a relayout, a rest and Read from here never take the line under the strip; the jump keeps the inset it landed with, so a relayout after Read here (the strip gone) or a reopen into the held session leaves the text still (LESE-280, LESE-313); Back shows the saved word at the very top; a seek that is no jump (a sampled offset, Back, a voice move) ignores the strip | U, E | exp | LESE-278, LESE-343 |
| I6b | Jump during momentum | jump target kept; window cancelled | E | exp | 206.8 |
| I6c | Jump cancels a window while pressed; drag continues | re-armed; after Go there (a committing navigate) the drag commits; after a contents jump it browses on | ET, U | exp | 206.8 |
| I7 | Search jump | target | E | green | 206.6a |
| I8 | Highlight / glossary jump | target | E | ? | 206.6a |
| I9 | Book-detail chapter jump | seed = chapter word; CAS; `stampFinished` false | E | green | 206.5 |
| I10 | Scrub (standard / RSVP) | paragraph start / last word on release | E | ? | 206.6a (standard), 206.12 (RSVP) |
| I11 | Next-chapter footer; auto-advance exactly once | as specified | E | ? | 206.6c |
| I12 | Browse enter / back / read-from-here, scroll + page | held word-precise | E | green / ? | 206.6c (scroll), 206.11 (page) |
| I12b | Long-move detector during a scroll | held = the pre-move word | U, E | exp | 206.6c |
| I12c | Auto-commit, then Undo | DB = anchor; view on the anchor | U, E | exp | 206.6c |
| I12d | Reading on at a browsed spot | after `BROWSE_RESUME_MS` (one minute) and three forward reading-paced settles the browsed spot is saved and browse ends; before that nothing is saved; a fast move or a jump starts the minute again | U | exp | LESE-277 |
| I12e | Leaving the book while browsing | header back and Android back ask first: Save this place saves the view's word, then leaves; Keep leaves with the anchor saved as it was; Stay in the book keeps browsing; outside browsing back leaves at once; a background, swipe-away or kill asks nothing and keeps the saved anchor | U, D | exp | LESE-277 |
| I13 | Rapid input (10 bursts in 2 s + taps) | DB = last intent; ordered | E, U | partial | 206.8 |
| I14 | Read-aloud follow / detach / listen-from-here (fake read-aloud) | per §10.3 | E | ? | 206.15 |
| I14b | Stop while detached (Q2) | Off + browse; DB = spoken word | U, E | exp | 206.15 |
| I14c | Tap / jump while listening, leave within 250 ms | target persisted | E | exp | 206.15 |
| I14d | Read-aloud 10 min screen off → force-stop → reopen | ≤ 5 s of speech lost | D | exp | 206.15 |
| I14e | Pause while detached; resume | held frozen and persisted; resume continues at held | U, E | exp | 206.15 |
| I14f | Back to voice | intent = spoken word before release; no browse-word save | U | exp | 206.15 |
| I14g | Native record while detached | `followHeld` + persist | U | exp | 206.15 |
| I14h | Native stopped event delivered before the resume handler (H1 order) | the native record wins; no stale persist | U, E | exp | 206.15 |
| I15 | RSVP play / pause / step; repeated pause | persisted; repeated pause writes nothing | E | exp | 206.12 |
| I16 | BLE notify, scroll + page | silent adopt, no toast; page mode doesn't echo the page start. During a gesture, RSVP (playing or paused), the voice or Quick RSVP playing, a device ahead waits and is decided when the gesture ends, RSVP exits, the voice pauses or stops, or Quick RSVP stops: still ahead of the reader's word and no newer row of another device seen meanwhile (its own rows echoed back do not count), adopted silently, else kept local; a later device move replaces the waiting one (§11.2 rules 3 and 5). A move RSVP or Quick RSVP held back is never adopted (LESE-301): the reader stays on RSVP's word, which is the saved one, and "Newer position from another device · Go there" offers it as a jump with Back; read past the device's word, nothing is offered. The voice and a gesture still adopt silently | E, D | exp | 206.7 (scroll), 206.11 (page) |
| I16b | BLE ahead of the DB but behind a queued local word | compares the gate/writer word | U, E | exp | 206.7 |
| I16c | BLE ahead of a dirty local backward move (E4) | device wins silently | U | exp | 206.7 |
| I16d | BLE-sourced write | no BLE push; no sync/db external derived | U | exp | 206.7 |
| I16v | The voice paused or stopped with a device ahead held back while it spoke | never adopted on its own (LESE-301 d-1): the reader stays on the voice's word and "Newer position from another device · Go there" offers it; after a stop or a pause Go there is a jump with Back (LESE-312): Back returns to the voice's word and saves nothing; paused, a resume reads on behind the view and Read here moves the voice there. This replaces I16's "the voice still adopts silently" | U | seen | LESE-309 |
| I17 | User scroll or turn right after a jump, scroll + page | the view follows at once, nothing is saved, Back returns to the pre-jump word; the browsed word is adopted only by the browse detectors (reading-paced forward settles past the resume threshold, I12d), Read from here, or an RSVP or Listen start (M7) | E | exp | 206.8 (scroll), 206.11 (page) |
| I18 | Foreign scroll ≥ 0.5 vh | `foreign-scroll` commit + telemetry | E | exp | 206.8 |
| I18b | Foreign scroll < 0.5 vh, then relayout | no save; the anchor follows; relayout aims at the foreign spot | Ex | exp | 206.8 |
| I18c | TalkBack scroll actions | per the device findings | D manual | ? | 206.8 |
| I18d | Foreign scroll < 0.5 vh after a seek that could not keep the kept offset (the keyboard and a relayout move a tapped word to the top; a jump near the end of the book leaves its word low) | no save, as I18b: the distance counts from where that seek put the word | U | exp | LESE-324 |
| I18e | Foreign scroll < 0.5 vh, a relayout that rewraps the kept word away from that shown spot (a larger line height), then another foreign scroll < 0.5 vh | no save: the distance counts on the shown spot, from where the relayout's seek put it, plus the drift that moved the view there; the near scrolls still add up to a far one; a far one still saves | U | exp | LESE-325 |
| I19 | Paused read-aloud (sleep / focus), then the reader scrolls | saved under view | E | exp | 206.15 |
| I20 | Detach while playing | browse held at the voice, following | U, E | exp | 206.15 |
| I21 | Every row of §10.3 | U row per transition | U | exp | 206.15 |
| I22 | Native record during a live session | noted + persisted | U, E | exp | 206.15 |
| I23 | Resume with a dead session, owner still read-aloud | `setOwner(view)` first; record applied | U, D | exp | 206.15 |
| I24 | RSVP exit while playing | last RSVP word persisted | U, E | exp | 206.12 |
| I25 | Resume after a deliberate move while paused (not browsing) | the voice restarts at the reader's word (D12) | U, E | exp | 206.15 |
| I26 | Auto-scroll (scroll layout): it runs, then a touch, wheel, key, jump or Pause stops it; also started while browsing, a view swap mid-run, a sync row mid-run | it owns the position while it runs: the view's word is saved at most every `OWNER_SAVE_MS` (source `auto-scroll`), its scroll ends are no verdicts and never browse; the stop pauses at once and saves the word at rest; started while browsing it reads from the browsed spot (M7); a view swap ends it at the old view's word; another device's row is kept off and offered, as while the voice speaks | U | exp | LESE-290 |
| I27 | Several jumps while browsing, then steps back and forward through them | each step back shows the spot the view showed before that jump (its word at the top, as a jump shows it), forward undoes a step; nothing is saved and Back still returns to the saved place; a new jump drops the steps forward; Read here at a stepped spot saves it; ending browse clears the steps; a search hit's ▲/▼ steps add no step, a jump from the hit list does (LESE-416.1) | U | exp | LESE-290 |

### Non-intent (must never save)
| ID | Scenario | Expected | Test | Red | Owner |
|---|---|---|---|---|---|
| N1 | Font / spacing / margin / family locally, scroll + page | zero writes; anchor kept | E | green | 206.9 (scroll), 206.11 (page) |
| N1b | Settings change during a live window | `lastCandidate` committed once; re-aimed; re-armed | E, U | ? | 206.9 |
| N1c | Columns / Text width change, scroll + page | zero writes; anchor kept | U, E | green | 296.1 |
| N1d | Scroll mode: a font, size or spacing change while the settled line starts above the top edge by at most `KEPT_LINE_ABOVE_EDGE` (the settle still takes a line the edge cuts that far) | zero writes; the line keeps that offset, it is not moved onto the top edge; the settle never takes a line further above | E | green | LESE-333 |
| N2 | The same via sync | zero writes | E | green / ? | 206.9, 206.11 |
| N3 | Orientation / width | zero writes | E | green | 206.9 |
| N3b | Resize across the Auto threshold (3→2→3 columns) and back | same word; zero writes | E | green | 296.1 |
| N4 | Height shrink 1 px / 300 px, including near the end | zero writes | E | partial | 206.9 |
| N5 | Font-face swap; OS font scale (emulated / D) | zero writes; re-aimed | Ex, D | exp | 206.9 |
| N6 | Late image above / in the cut item / upgrade / `src→null`, scroll + page | zero writes; anchor held | Ex | exp | 206.9, 206.11 |
| N7 | virtua first measurement (nudge ±1, resize above, resize the cut item), at normal rate and at 1 fps | zero writes; anchor ±2 px | Ex, E-1fps | exp | 206.2 (save), 206.9 (view) |
| N8 | Fractional CSS geometry + one DPR 2.625 smoke; reopen ×5 | zero writes | Ex | exp | 206.2 |
| N9 | Selection toolbar / dictionary / note sheet | zero writes | E | partial | 206.8 |
| N9b | The reader's own selection (LESE-274): long press + hold-move extends, a handle drags either end, word by word, scroll + page | zero writes; the view does not scroll under the finger; no native selection | U, E | exp | LESE-274 |
| N9c | Page layout: a selection handle held past the page edge (LESE-274) | the page turns quietly (no animation, no `sink.turn()`), the selection extends; zero writes, no browse, the controller's word unchanged; stops at the book's ends | U, E | exp | LESE-274 |
| N10 | Newer sync pull while idle | adopt + smooth jump + toast; later flush clean. Idle only: a pull mid-gesture or during playback waits and is decided at its end (N10e, I16) | E, EA | exp | 206.7 |
| N10b | Pull while local is newer | kept, re-persisted above; Go-there toast | U, E | ? | 206.7 |
| N10c | Auto-open racing the startup sync | as N10 / N10b | E | exp | 206.7 |
| N10d | Pull while browsing | held moves only; no toast | U, E | exp | 206.7 |
| N10e | Pull mid-gesture / during RSVP / read-aloud | deferred, then evaluated | U, E | exp | 206.7 (rules), 206.8 (gesture) |
| N10f | Own echo after any commit | zero adopts / aims / toasts | U, E | exp | 206.7 |
| N10g | Pull racing an in-flight write | register blocks the overwrite | U, E | exp | 206.5 |
| N10h | Remote clock +2 min | accepted locally and on the server; no rewind | U, EA | exp | 206.7 |
| N10i | Local clock backwards / near the epoch | revisions still increase | U | exp | 206.6a |
| N10j | Canonical: move, background, resume, pull | adopt + toast | U, E | exp | 206.7 |
| N10k | Two pulls while idle | both adopted | U | exp | 206.7 |
| N10l | Adopt Undo | DB = previous; view back | E | exp | 206.7 |
| N10m | Keep path, then Go there | re-persist; Go there jumps and persists | U, E | exp | 206.7 |
| N10n | Repeated conflicts under skew | loop ≤ cap; revisions increase | U | exp | 206.7 |
| N10o | Second adopt within 10 s | replaces the toast; Undo → the position before the first adopt (D11) | U, E | exp | 206.7 |
| N10p | Deferred external superseded by a local commit, different word | Go-there toast | U | exp | 206.7 |
| N10q | Conflict while owner is RSVP / read-aloud | keep; no aim | U | exp | 206.7 |
| N10r | A pull while the reader's own scroll since its save has not settled yet | kept, not adopted; Go there moves to the other device's word | E | seen | LESE-309 |
| N10s | The reader moves on (any commit of theirs) after an adopt | its Undo toast is dismissed and ends; a scroll the reader did not make leaves it | U, E | seen | LESE-309 |
| N10t | RSVP on screen and paused after playing: a newer position from another device | the reader stays on RSVP's screen: a pull it follows (adopted with Undo, or Go there after RSVP playing wrote its own word over the device's) shows as RSVP's paused word and saves as that move, never as RSVP's own word | U, E | seen | LESE-309 |
| N10u | A row from another device waiting for the reader's gesture, which a later save of the reader's then lands over | not followed once the gesture ends: the DB holds the reader's word, nothing is adopted or offered | U | seen | LESE-314 |
| N10v | A write of the reader's landing after a position no newer than the row it replaced was adopted while it was on its way | the row holds the write's word: a later move to the adopted word is written, never skipped as already saved | U | seen | LESE-314 |
| N10w | A row a pull skipped for the newer one in the DB (the reader's own write, landed or in flight) is kept over a move of the reader's, or lands on the reader's word before a failed save of it was written again | the skipped row changes nothing in the DB: the move or the failed save is still written, never counted as saved | U | seen | LESE-317 |
| N10x | A write of the reader's landing after a row newer than its stamp was adopted while it was on its way, then a failed save after it | the retry builds on the adopted row's revision: it lands, never comes back stale and dropped | U | seen | LESE-317 |
| N11 | Discussion marker inserted after a save | zero writes | Ex | exp | 206.9 |
| N12 | Glossary avatars / goal divider | zero writes | Ex | ? | 206.9 |
| N13 | WordIndex identity change mid-RSVP | no rewind, no write | E | exp | 206.12 |
| N13b | Content swap mid-RSVP / scroll / page | remapped; DB in new units | E | ? | 206.13 |
| N13c | Saved word ≥ wordCount | clamped; no write | U, E | ? | 206.6b |
| N13d | RSVP fallback index | no notes until the canonical index | U | ? | 206.12 |
| N13e | Writer remap; swap drains first; a gate commit arriving between the drain and the unit commit | held by the swap lock, remapped, then written in new units; no old-unit write after the swap | U | exp | 206.13 |
| N13f | Native record with a mismatched fingerprint | scaled | U | exp | 206.15 |
| N14 | RSVP scrub container resize | no report: the paused word stays, zero writes; a scrub after it still moves the word | E | ? | 206.12 |
| N15 | Compensation while browsing | no browse entry or auto-commit | E | ? | 206.8 |
| N16 | `commitChapter` | `updated_at` unchanged | U | exp | 206.7 |
| N17 | BLE single connect while open | silent adopt when ahead | E | exp | 206.7 |
| N18 | Momentum tail after close | tail reopen only on content delta; one commit | ET | ? | 206.8 |
| N19 | Web second tab | takeover screen; no DB | E | exp | 206.16 |
| N19b | Steal from a frozen holder | fence blocks the old tab; no snapshot overwrite; pending reconciled | E | known 3.0 limit: there is no steal, a frozen tab cannot be taken over by "Use it here"; the user closes that tab (exit checklist) | 206.16 |
| N19c | Old tab save racing a steal (TOCTOU) | pending survives; reconciled via CAS | E | exp | 206.16 |
| N20 | Relayout signal (including a first RO observation) suppresses foreign | no foreign commit within `AIM_SETTLE_MS` | U, Ex | exp | 206.8 |
| N22 | `position_rev_regression` never fires in the suite (tombstones/inserts excluded) | – | E | exp | 206.5 |
| N23 | End of the book: a clamp, the keyboard, or a move up and straight back that leaves the saved word visible below the top word | zero writes; the saved word stays (part 2 §7.1 end-of-book rule) | U, E | seen | LESE-309 |
| N24 | Scroll mode: a move of 40 px and straight back within one scroll-end tail (`TAIL_MS`) | one gesture that moved nothing: zero writes | U, E | seen | LESE-309 |
| N24t | A jump, a jump aside (also during a turn's slide), Back or a word tap while a scroll-end or turn tail is still pending | the move replaces the settle and ends the gesture once (a listener that moves the reader ends no second one): rows held for it are decided at once, nothing of the dropped settle is saved; an input armed before a jump aside claims no later scroll | U | seen | LESE-312 |
| N24w | Scroll mode, a scroll-end tail pending: the view shifting without a scroll event, a new scroll, a finger put down, RSVP taking over; a checkpoint under a finger held past `MAX_IDLE_LIVE_MS` | the tail is still the gesture; it samples when it ends, so a shift is settled where the view rests; a new scroll continues the gesture; a press or RSVP settles it first; a checkpoint saves at once, without a tail | U | seen | LESE-312 |
| N24c | Scroll mode: a move under `MOVE_PX` (4 px), one of `MOVE_PX`, and at the end of the book a scroll back that leaves the saved word below the view | under `MOVE_PX` nothing moved: no write, the kept offset unchanged; `MOVE_PX` saves the word the view rests on; the end-of-book exception holds only while the saved word is still in the view, so the scroll back saves where it rests | U | seen | LESE-312 |
| N24d | Scroll mode: a move under `MOVE_PX` after a seek that could not keep the kept offset (the keyboard and a relayout move a tapped word to the top; the end of the book leaves a jump's word low in the view), or after a relayout re-showed a foreign spot | nothing moved, as N24c: the content baseline is where that seek put the word (§7.1: set by the last aim end); the kept offset is unchanged, so closing the keyboard shows the word where it was tapped; a move of a line still saves | U | exp | LESE-325 |
| N25 | The voice playing with the view following it: a scroll the reader did not make | the view stays with the voice; no foreign save, no browse | U, E | seen | LESE-309 |
| N26 | Page mode: a device's position arriving while a turn's page still slides in (`TURN_MS`) | the device's position replaces the turn: the turn's page is never saved or echoed | U, E | seen | LESE-309 |
| N26r | Page mode: a newer row from another device arriving while a turn's page still slides in | the row waits for the turn's settle like a gesture's (§11.2 rule 3): the turn is saved above it and the row is offered with Go there | U | seen | LESE-309 |
| N26t | Page mode: a turn while the last turn's page still slides in, a row from another device waiting for it | the turns are one gesture: the row waits for the newest turn's settle and is decided against it (kept, Go there), never adopted over the newer turn | U | seen | LESE-314 |

### Content edges
| ID | Scenario | Expected | Test | Red | Owner |
|---|---|---|---|---|---|
| C1 | End of book / trailing figure (scroll) | end-of-book rule; no chase | E | green | 206.9 |
| C2 | Span-less heading, scroll + page | ceiling anchor, heading-item mode | E, U | page ? | 206.9, 206.11 |
| C3 | Figure at the top (scroll) | stable | E | green | 206.9 |
| C3p | Page mode, turn onto a figure-only page, then reopen / rotate / font change on the same device | reopens **on that figure page**, via the hint (`hint.rev === ack.rev`); DB = ceiling anchor; another device lands on the text after the figure | E, U | known 3.0 limit: the new page layout keeps no figure-page hint, it reopens on the page holding the anchor word (exit checklist) | 206.11 |
| C3p2 | Page mode: on a figure page F, turn forward to the text page P (same anchor word, no write), then reopen | reopens on **P** (hint cleared by the word-page commit) | E, U | known 3.0 limit: the new page layout keeps no figure-page hint, it reopens on the page holding the anchor word (exit checklist) | 206.11 |
| C3p3 | Page mode: jump to P, turn back to the figure page F (same anchor word, no write), then reopen | reopens on **F** (hint set with the current `ack.rev`) | E, U | known 3.0 limit: the new page layout keeps no figure-page hint, it reopens on the page holding the anchor word (exit checklist) | 206.11 |
| C3q | Page mode: several figure-only pages before one paragraph; trailing-figure page (serial) | each reopens on its own figure page; a trailing commit triggers no `advanceChapter` | E, U | known 3.0 limit: the new page layout keeps no figure-page hint, it reopens on the page holding the anchor word (exit checklist) | 206.11 |
| C3r | Figure before a `# ` heading | anchor = the heading's first rendered word (ceiling), not the previous chapter's last word | U | exp | 206.11 |
| C4 | Hyphen / dash splits | correct span | E | ? | 206.8 |
| C5 | 3k-word paragraph reopen | stable | Ex | ? | 206.9 |
| C6 | Empty / short book; empty chapter page | no write, no throw | E | partial | 206.6a, 206.11 |
| C7 | Heterogeneous paragraphs at depth (novel fixture), at 1 fps | stable ×5 | E-1fps | ? | 206.2, 206.8 |
| C8 | A PDF's pages are linked to its words: at import, or on the first page view of an older PDF while "Preparing pages N / M" shows | only the page map is written; position, stats and `updated_at` unchanged | U | green | 262.3 |
| C8b | The book's text changes by a sync revision (or its tokenizer or stored file), then a page view | the stale map is never read; it is rebuilt from the new revision before use; no position write | U | green | 262.3 |
| C9 | A PDF opens in page view (the per-book choice in Aa) | opens on the page that holds the saved word and marks its line for a moment; no write; position, stats and `updated_at` unchanged | U, E | green | 262.27 |
| C9b | Text → Pages → Text, and again, with no turn | the stored row and its reading sessions byte-identical; no save request | H, E | green | 262.27 |
| C9c | Page view: resize, rotate, relayout, re-attach, Back outside browse | no write; the page stays | U | green | 262.27 |
| C9d | Page view: a turn onto a linked page | one settle save of the page's first word, through the session's save writer; Text then opens there | U, E | green | 262.27 |
| C9e | Page view: a turn onto a page not linked to the text (or no map at all) | no write; a dismissible note says the place stays; the page is kept on this device beside the saved word and reopens while that word is unchanged | U, H | green | 262.27 |
| C9f | Page view: from an unlinked page back onto a linked one | saves that page's first word again; the kept page is dropped | U | green | 262.27 |
| C9g | Page view: quick turns, and a jump with Back | turns never enter browse by pace; only a jump browses, without a write, and Back returns to the saved word's page | U | green | 262.27 |
| C9h | Page view: a jump by the page slider (drag or keys) or a typed page number | shows that page and browses, with the way back; no write until Read here or reading on there; a jump onto an unlinked page (no word to browse to) browses with the saved word kept (LESE-288 d-1, LESE-312): Back returns to the page it left, a browse it starts in keeps its anchor, Read here saves no word and keeps the page on this device beside the saved word; a device's position adopted meanwhile moves the saved word with the anchor, so Read here saves no older word; while browsing the page kept before the browse stays kept (a kill mid-browse reopens there), a page only browsed to is kept only at Read here; with the voice or RSVP holding the position the jump is a turn | U | green | 262.6 |
| C9i | Page view: zoom (pinch, double tap, Ctrl/Cmd + − 0, the bar's buttons), a new fit, rotate or resize while zoomed | the page stays; no write; the fit is kept per book on this device | U | green | 262.5 |
| C9j | Page view: a typed page number outside the book (or not a whole number) | the field says which pages exist; the page stays; no browse, no write | U | green | 262.6 |
| C9k | A page book (a PDF with no text): turns at any pace, then the last page | each turn saves its page (`page × 1000`) as a settle; turns never browse, only jumps do; in the strip the last page shown finishes it (LESE-327: the reader stores the finish, the position write never does); in Page view reaching the last page by turns finishes nothing, the end page after it offers Mark as finished (LESE-339); a one-page book is finished only by Mark as finished, never on open (LESE-414.1); its sitting counts time with no words | U | green | 262.7 |
| C9l | Two devices turn a page book offline, then sync (one changed its reading direction while behind on position) | the later turn wins on both sides; the direction change keeps its own stamp and survives the other device's newer position | U, H | green | 262.29 |
| C9m | A client or server that does not read page books (no `page-books:v1`), or a word entry for a page book | the server never sends a page book to such a client and the app never pushes one to such a server; a word position, count or finished stamp is never taken for a page book, nor a page one for a book with text; nothing clears the page fields | U, H | green | 262.29 |
| C9n | Sync refuses a malformed page entry (unknown unit, page options, fingerprint or format, a count not in whole pages, page text) | the whole push is refused and nothing is stored; the app leaves such a book out of its push instead, and a backup still restores it | U, H | green | 262.29 |
| C9o | Page view of a PDF: a chapter chosen in Contents (the text's chapters, placed on pages by the page map) | shows the page holding the chapter's word and browses to that word, with the way back; no write until Read here or reading on, and Read here saves the chapter's word; a chapter on no linked page is the unlinked jump (C9h): it browses with the saved word kept, Back returns, no write; without a map Contents lists no chapters | U | green | LESE-278 |
| C9q | A page book: the app is killed, or backgrounded and reopened, mid-book | it reopens on the last turned page: each turn hands its page to the save writer as a settle the moment it lands, so nothing waits for a pause | U, E | green | 262.7 |
| C9r | The WebView renderer dies with a page book open (Android 8 or later) | the app restarts into that book at its last saved page and the restart writes nothing; after a second loss within 30 s the app closes and its next start is the normal launch | U, E | green | 262.26 |
| C9s | A page book: a bookmark chosen in Contents from another page | shows its page and browses there, with the way back; no write until Read here or a turn; the bookmark reads Page N of M | U | green | 262.8 |
| C9t | A page book backed up and restored, or pulled to a device that lacks it | it comes back as pages with its count, page and finished state; no word count is given to it | U | green | 262.7, 262.29, LESE-282 |
| C9u | App migrations 0074 (page fields), 0075 (fingerprint backfill) and 0076 (merge target) on an install with books | no existing column changes (position, count, stamps, `updated_at`); every existing book stays a word book | U | green | 262.7, 262.29, LESE-282 |
| C9v | Keep one merged two page books of one file on device A; device B read further in the merged-away copy (and bookmarked it) before it pulled the merge | the merge's tombstone names the kept book (the server keeps the name only for a live page book of the same account, file and page count); B's pull carries the copy's further place, bookmarks, earliest finish and first sitting into the kept book under the merge's own rule, then deletes the copy; the carried place keeps the copy's revision (above the kept book's), so it never outranks later reading of the kept book; the kept book's place never moves back | U | green | LESE-282 |
| C9w | A merged-away tombstone that cannot be carried: a plain delete, a target of another account, file, page count or unit, a kept book deleted here or on the server, a copy deleted here, an older client, a failed carry, a carry that loses a race or meets reading on the copy | nothing is carried and the copy is deleted as any tombstone; a deleted book stays deleted and gains nothing; the server never stores or moves the name for a bad target and never sends it to a client without `page-books:v1`; a word book's entry is unchanged; a failed or raced carry keeps the copy for the next pull | U | green | LESE-282 |
| C9x | A page book in Scroll (the webtoon strip, Aa Layout): the reader scrolls at any pace, flings included, and comes to rest | the place at the top of the screen saves at rest as a settle: `page × 1000 + permille`, the permille the place within that page; the strip's own scroll (a page's size landing, a seek) writes nothing; scrolled to the end, the last page is saved even when its top is on the page before, and finishes the book. A move faster than `STRIP_BROWSE_SCREENS` allows browses as text does (LESE-334): no save, no sitting credit (the sitting rewinds to the anchor), no finish, so a close leaves the place where reading stopped and the end block offers Mark as finished; reading on at reading pace there makes it the place again (I12d) and a later rest on the last page finishes the book. The paged view keeps C9k: turns never browse, and reaching the last page there finishes nothing | U, ET | green | 263.2, LESE-334, LESE-339 |
| C9y | Scroll: reopen, another device or width, rotate or resize, a page's real size landing above the place | it opens at the saved page and permille; a size or width change keeps the place at the top as the strip's own scroll; no write | U | green | 263.2 |
| C9z | A page book switched Single → Scroll → Single (Aa Layout) with no turn or scroll | the same page and place; no write; the layout is kept per book on this device | U | green | 263.2 |
| C10a | Scroll on e-ink: a tap on an outer third, a swipe or a page key | moves one screen at once with a tenth of the last one kept, without animation, and saves at rest as a scroll does; the pages are drawn as they are | U | green | 263.2 |
| C10b | A page book's direction changed (Aa, More page options), its fit or layout changed, or another device's direction arriving by sync | the page and place stay; no position write; only the page options and their stamp change; right to left changes which side turns forward, never the page number | U | green | 263.3 |
| C10c | A manga's file says right to left (ComicInfo), opened for the first time on a device with no options set (an import, or a pull) | it opens right to left; the hint is kept once without a stamp, so the reader's own choice, stamped, wins and syncs; a book with options set keeps them | U | green | 263.3 |
| C10d | Double page: a turn, a turn onto the last spread, or forward from a jump onto the last spread's first page | the position is one real page: the next spread's first page in reading order (the lower page, either direction), the last spread's last page, so reaching it is the last page (in Page view that finishes nothing, C9k); a jump or Go to keeps the page jumped to | U | green | 263.4 |
| C10e | Double page turned on or off, Offset or Cover on its own changed, the device rotated or the window resized below or above the room for two, or a page's size learned that re-pairs the spreads | the same page; the view shows the spread holding it; no position write | U | green | 263.4 |
| C10f | Scroll (the webtoon strip): zoomed in by a pinch, a double tap, Ctrl + wheel, Ctrl/Cmd + or − or the bar, panned sideways, then back to fit, with no vertical scroll | the place at the top is kept: no position write, no settle and no reading session; back at fit by the bar, the keys or a double tap the kept place is on top, by a pinch or Ctrl + wheel the point under the fingers or the pointer stays where it is (LESE-344); the zoom is view state only, never saved or synced, and opens at fit; a pan while zoomed is never a strip scroll | U, ET | green | 319, 344 |
| C10g | Scroll, zoomed in: the reader scrolls vertically, with or without a sideways part | it saves the top place at rest as C9x does; the sideways part is no scroll | U | green | 319 |
| C11 | Scroll mode: a seek with an offset kept for a taller view than this one (the word would land below the view) | the word goes to the top; an offset inside the view is kept | U | seen | LESE-312 |
| C12 | Drawing on a page view's pages (the pen, then Done): strokes, taps and swipes in the turn zones, Space, Back, undo and redo | no page turns (C12c has the turns asked for), no link or pin opens, no bars toggle and nothing saves a position; the turn buttons at the page's sides are gone and a drag never starts; two fingers still zoom; in Scroll a scroll while drawing reads no place (C12b says where Done leaves the view); after Done turns work again | U | green | LESE-297.1 |
| C12b | Scroll: Done after drawing, the view scrolled while drawing (two fingers, the middle button) | the view stays where the user drew; away from the place it shows as Browsing with the way back and saves nothing until Read here or reading on, as a jump does (on a page the text does not hold, as C9h's unlinked jump); back on the saved place, not scrolled since a jump made while drawing, or with RSVP, the voice or auto-scroll holding the position, Done shows the held place instead (LESE-413.8 d-1) | U | green | LESE-412.1 |
| C12c | Page view, drawing: Previous or Next page among the drawing tools, an arrow, Page Up/Down, Home or End, or a volume key set to turn pages; then Done | each is the reader's own turn and saves its page at once, as C9k; none happens during a stroke; the first and last page stop them, so the page after the end never opens over a drawing; Done stays on the page shown and saves nothing itself | U | green | LESE-439.1 |

### Properties (fast-check)
| ID | Property | Owner |
|---|---|---|
| P1 | Random sequences over commit, note, nativeRecord, followHeld, persistDue, flush, external (rev </=/between/>, src sync/ble/db, fp ±), writer events (applied/observed/conflict/failed), setOwner, registerView, hold, release, back, toastAction, hide, dispose, window live. Fake register DB with CAS + LWW; writes acked, failed, abandoned or wedged; abandon = re-seed. After drain, DB = the reference model. | 206.4 |
| P2 | No persist when `positionWord === ack.word` and nothing failed | 206.4 |
| P3 | A stale producer leaves the state deep-equal | 206.4 |
| P4 | Abandon + re-seed → intent = the last emitted word | 206.4 |
| P5 | Writer revisions strictly increase; ≤ 1 in flight; queue ≤ 1; no write behind `possiblyInFlight` | 206.4 |
| P6 | flush when clean → nothing; flush;flush → ≤ 1; nothing after dispose except drain | 206.4 |
| P7 | held + owner view → DB = held after drain | 206.4 |
| P8 | Adopt iff rules 1-6 say so; deferred is always re-evaluated | 206.4 |
| P9 | Own echo never adopts (I7) | 206.4 |
| P10 | Conflict events handled exactly once per seq | 206.4 |
| P11 | `dirty` unaffected by other origins (I11) | 206.4 |
| P12 | Reconcile never bumps a rev and never resurrects a cleared entry | 206.4 |
| W1 | No input → zero commits, except foreign ≥ 0.5 vh | 206.4 |
| W2 | Pure compensation (ΔscrollTop ≠ 0, Δcontent = 0) never commits | 206.4 |
| W3 | Live input + displacement ≥ 4 px → exactly one commit after the final quiet (tail-merged) | 206.4 |
| W4 | touchcancel / dropped pointerup / early debounce + tail → exactly one commit at rest | 206.4 |
| W5 | A jump cancels without a commit; re-arms while pressed | 206.4 |
| W6 | No commit before `initialSettled` | 206.4 |
| W7 | Armed with nothing pressed closes after `RELEASE_QUIET_MS` | 206.4 |
| W8 | Own-aim scroll events never change state | 206.4 |
| W9 | Every window ends or checkpoints (I10) | 206.4 |
| W10 | Tail reopen only on `contentDelta ≠ 0` | 206.4 |

---

