# ADR-0008: An own renderer without virtualization

Date: 2026-11-19
Status: Accepted

## Context

The legacy reader's scroll view virtualizes paragraphs with virtua, which guesses unrendered
heights. Wrong guesses shift the scroll position, which led to compensation scrolls, an anchor hold,
settle detection and timing bugs that only real Chrome showed. The position is sampled from the
screen after a scroll settles, behind a 1500 ms jump guard. One `index.tsx` of over 3,000 lines coordinates
RSVP, read aloud, browse mode, sessions and overlays.

ADR-0005 commits to drawing the canonical words from the book format (ADR-0006). The open question
was whether an own renderer reaches zero drift and good performance on long books without
virtualization. The E1 gate's renderer prototype (LESE-80.1, `docs/e1-gate-report.md`) answered it on
*In Search of Lost Time* (1.22M words) and *Morning Star*:
- 0 drift in 51 drift checks per book (plus 22 threshold checks): fast turns, 1 fps, double mount, reopen, font change with 30+
  sections mounted, rotation, read-aloud follow and the RSVP switch.
- Every measured threshold met at 1x and at 4x CPU throttle. Fling at 59.9 fps with no long tasks;
  page-turn p95 at most 34 ms; open in at most 39 ms; font change with 33 sections mounted in at most
  408 ms; heap at most 21.4 MB with 0.1 MB growth over a 30-section session.
- The Pixel and Boox were not measured. The author ruled the headless columns enough for the gate
  (LESE-80.1 brief d-1).

## Decision

**An own renderer, built in modules around a DOM-free position controller, with no virtualization.**
- **Layouts:** scroll and page, behind one interface: `render`, `goToWord`, `visibleWords`,
  `rectsFor(span)`, `onUserNavigate`. Layouts report only user navigation.
- **Position controller:** one owner, a plain state machine with no DOM. It holds the kept word, the
  owner (view, RSVP, voice, jump preview) and the save writer. After any relayout the reader re-seeks
  the kept word and never re-samples it from the view (plan D5, LESE-103).
- **Sections** (chapters, split when huge) are rendered once, imperatively, as plain DOM outside
  React reconciliation. There are no per-word elements: words are found through text offsets and
  Ranges. React owns only the chrome. The renderer and controller live outside the React lifecycle,
  so a double mount cannot clobber them.
- **Scroll mode:** real DOM per section; the next section is only appended below. Content above the
  viewport is added or removed only at idle (after `scrollend`, no touch or fling), with synchronous
  `scrollTop` compensation. No `content-visibility: auto` on paragraphs.
- **Page mode:** an evolution of today's page view (CSS columns with `column-fill: auto`, transform,
  bounded chunks), rendered from the format. Per-page fill is the fallback for slow WebViews.
- **Decorations** (highlights, search hits, active word, glossary underline) use the CSS Custom
  Highlight API. Only badges, the goal line and the reading ruler are overlay elements, placed from
  `rectsFor`.
- **Module budgets:** `index.tsx` only composes; features use the interfaces, never layout internals.
- It shipped behind a labs flag until 3.0. Update 2026-11 (LESE-302): it is the only reader;
  the legacy reader, its labs switch and the remote reader flags are removed, with no per-book
  way back.

## Reasons

- **All heights are real**, so nothing is estimated and nothing drifts. The prototype's idle
  compensation shifts stayed at or below 0.4 px.
- **Intent, not sampling.** A controller without DOM runs the position case matrix as fast unit tests,
  and relayouts cannot move the saved word.
- **Fast enough without virtualization.** A whole Proust volume opened with 21.4 MB of heap; memory
  stays bounded by trimming sections above at idle.
- **Static text gains nothing from reconciliation.** Imperative DOM avoids reconciling thousands of
  paragraphs.

## Consequences

- The device budgets (Pixel, Boox: open time, frame rate, page-turn latency, memory) remain a 3.0 exit
  criterion (LESE-92 ac-2). The gate measured none of them on a device.
- The prototype's open findings join the position harness (LESE-103.3): catch-and-flick can lose the
  second fling's save, the double-mount check never reads its stale seed, the scroll checks compare
  the save with the function that made it, there is no database round trip on reopen, and page
  turns at 1 fps are synchronous.
- `caretPositionFromPoint` needs a fallback for old Boox WebViews.
- Highlight API cost grows with registered ranges; ranges are registered only for mounted sections.
- Not carried over: `scroll-view`, `use-anchor-hold`, virtua, the settle / browse sampling logic,
  per-word spans and the happy-dom position specs.
- The risk that the renderer grows into the next monolith is held only by the module budgets and the
  harness.

## Not revisiting

Architecture passes should not re-propose:

- Virtualizing paragraphs or estimating unrendered heights.
- Sampling the position from the view after a scroll settles.
- Rendering book text through React reconciliation or with per-word elements.
- Inserting or removing content above the reading position during a touch or fling.

Reopen only if: the Pixel or Boox run misses the budgets by 2x or more with no fix in the layout,
or long sessions show unbounded memory despite idle trimming.
