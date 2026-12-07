# E1 gate report: new reader feasibility

Date: 2026-11-19
Tickets: LESE-80 (gate), LESE-80.1 renderer prototype, LESE-80.2 format fidelity, LESE-80.3 revision drill, LESE-80.4 this report
Plan: the 3.0.0 release plan (kept outside git), §3 D1–D5, §5 E1; its decisions are in ADR-0005 and `docs/exit-checklist-3.0.md`

**Verdict: GO with named fixes.** The renderer prototype met every pre-registered threshold it could
measure, with zero drift. The fidelity test lost no text, and its two misses are fixable: one missing
code point range in tokenizer v2 (LESE-221), and four structures (ruby, MathML, tables, verse) the
format must carry as first-class nodes. The revision drill landed every anchor on the right words through a 1 → 2 → 3
chain. The ESP32 leg of the drill landed separately (LESE-72.8). The author's answers on the
subtask briefs settle the open judgement calls (below). ADR-0005 to ADR-0008 record D1–D4.

## How the gate ran

Each test wrote its thresholds down as a decision on its ticket before it ran anything (80.1
decision `b1588523`, 80.2 decision `d07b1970`; 80.3 had its pass rule in its AC and the reject
decision `d0aa988b`). Each subtask then went through a gate and independent correctness and tests
reviewers, and their findings were fixed or recorded on the ticket. The spike code was in
`apps/capacitor/src/spikes/e1/` and `apps/capacitor/scripts/spike-e1/` (commit 9f62704, removed
in LESE-257; read it with `git show 9f62704`) and
`apps/web/src/lib/revision-drill.integration.test.ts` (commit 0a87756). None of it ships.

## 1. Renderer prototype (LESE-80.1)

A hidden route renders today's stored text of *In Search of Lost Time* (1.22M words, 227 sections)
and *Morning Star* (171k words, 75 sections). It uses the D4 scroll layout (real DOM per section,
append below, changes above only at idle), a page layout and a DOM-free position controller (D5).
A Playwright/CDP driver runs every scenario in both layouts at 1x and at 4x CPU throttle, and three
of them (page turns, a scroll fling, a font change) at 1 fps (BeginFrameControl).

**Hard gate, drift = 0: met.** 51 drift checks per book (plus 22 threshold checks), 0 failed, max
drift 0 words. The scenarios were:
fast page turns, 1 fps scroll, turns and font change, double mount with a stale seed, reopen without
input, font change mid-section with 30+ sections mounted, rotation, read-aloud follow, RSVP switch
and back, fling save, tap stops a fling.

**Metrics** (Morning Star / Proust, headless Chromium):

| Metric | 1x | threshold | 4x throttle | threshold | Result |
|---|---|---|---|---|---|
| fling fps median | 59.9 / 59.9 | ≥ 55 | 59.9 / 59.9 | ≥ 50 | met |
| frame time p95 | 16.7 / 16.7 ms | ≤ 25 | 16.7 / 16.7 ms | ≤ 33 | met |
| long tasks in a fling | 0 / 0 | 0 | 0 / 0 | 0 | met |
| page-turn p95 | 19 / 13.9 ms | ≤ 50 | 34.3 / 25.3 ms | ≤ 100 | met |
| time to open | 14.8 / 12.9 ms | ≤ 500 | 28.2 / 38.7 ms | ≤ 1500 | met |
| font change, 33 sections mounted | 57.9 / 100.4 ms | ≤ 300 | 235.7 / 408.4 ms | ≤ 1000 | met |
| heap after open | 10.4 / 21.4 MB | ≤ 150 | same | ≤ 150 | met |
| heap growth, 30-section session | 0.1 / 0.1 MB | ≤ 50 | same | ≤ 50 | met |

Not measured: the Pixel and Boox columns (no device was attached). The pre-registered rule
reports them as not measured, never as met. **The author ruled that the headless columns are enough
for this gate** (80.1 brief d-1: "Yes, headless is enough (Recommended)"). The 4x fling column
matches 1x exactly: the 600 px flings append no section, so throttling had nothing to slow down,
and it says little about fling cost on a phone. The device budgets stay a
3.0 exit criterion (LESE-92 ac-2).

Left open, carried into E1:
- Catch-and-flick can lose a save. A touch catches a fling, the finger flicks again, and the second
  fling's resting position is not saved. Found at re-review and not fixed. LESE-103's harness must
  cover it.
- The double-mount check cannot fail on its seed: the remount always finds a live controller, so
  the stale seed is never read. The scroll fling, tap and 30-section checks compare the save with
  `firstVisibleWord`, the function that made it. LESE-103's harness needs independent expectations
  for both.
- Reopen has no database round trip; page turns at 1 fps were synchronous, so that segment says
  little about turns.
- The prototype still reads today's in-band `#` heading lines. The format carries headings out of
  band (ADR-0006).

## 2. Format fidelity (LESE-80.2)

A prototype importer (never drop text, computed-style pass, scripts never run) converted 25 files:
21 reflowable EPUBs (20 distinct: one Downloads file is Morning Star again, so the totals count it
twice), one fixed-layout EPUB and 3 PDFs. Sources: Standard Ebooks, Gutenberg, IDPF
samples, Pro Git and the author's own EPUBs. The reference is each section rendered in Chromium
with its publisher CSS, which is what Readest's foliate-js shows before its overrides. Readest itself
was not installed; the proxy was pre-registered.

| Metric | Result | Threshold | |
|---|---|---|---|
| Content loss | 0 of 18.1M reference chars, 0 skipped spine items, 0 render round-trip loss | 0 | met |
| Fixed layout refused | Page Blanche refused with `FIXED_LAYOUT` | refused | met |
| Styled characters preserved, set / worst book | 100% / 100% (614,595 chars) | ≥ 95% / ≥ 90% | met |
| Symbol coverage under tokenizer v2 | 99.99997% (6 lone U+0060 in Pro Git) | 100% | **missed** |
| Blind A/B: "no content or meaning lost" | 35 / 42 = 83% | 100% | **missed** |
| Blind A/B: "reading experience acceptable" | 38 / 42 = 90% | ≥ 80% | met |
| PDFs through today's importer | all 3 import; coverage 100% except the 6 backticks | reported | |

**The misses and why they are fixes, not a no-go.** The pre-registered rule gives GO when a miss
"has a named cause that a prototype fix closes". Neither miss was closed in the prototype, so this
GO rests on the author's rulings below, not on the rule alone:
- **U+0060.** A lone backtick is not in `V2_SYMBOL` (`packages/core/src/tokenizer.ts`). The fix is
  one range, filed as **LESE-221**. **The author asked for its own ticket** (80.2 brief d-1:
  "Yes, own ticket (Recommended)"). Version 2 is pinned by a golden test (a change needs a version 3,
  per CONTEXT.md), but no book and no released client uses it yet. So LESE-221 must land before any
  book is tokenized under v2. **The author ruled that LESE-221 amends v2** and re-pins its golden
  hash, with CONTEXT.md updated to match, rather than adding a v3 (80.4 brief d-1: "Yes, amend v2
  (Recommended)").
- **A/B structural losses.** No text was lost. The structure was flattened:
  - ruby flattened and vertical writing lost (2 pairs);
  - MathML split into one token per line (1);
  - a table flattened (1);
  - verse lines turned into paragraphs (2).

  **The author ruled that first-class format nodes for these count as fixable format work, so the
  miss reads as GO with fixes** (80.2 brief d-2: "Yes, GO with fixes (Recommended)"). They are format
  requirements for E1 (below). **The author also ruled the model judge enough**, with no human A/B
  judge (80.2 brief d-3: "No, model judge is enough (Recommended)").

Pair 26 was a harness artifact: the shot was taken before its images loaded. The original rendering
itself lost content in 4 pairs.

Findings that shaped the format:
- Headings must be out of band. In-band `#` markers turned Pro Git's `# comment` code lines into
  headings (213k chars of render loss before the fix).
- Today's importer keeps fewer images than the prototype in 9 books. Its loss figures (0 to 2.4M
  chars per book) are an unreliable upper bound, because its normalizations defeat the aligner.

Gaps:
- No InDesign trade novel. Class-based italics are covered only through the Calibre books and a
  unit test.
- The style metric measures only the six flags the prototype keeps (italic, bold, small caps,
  superscript, subscript, monospace), not what that model drops.

## 3. Revision drill (LESE-80.3)

An integration test against a throwaway Postgres re-imports a book twice with two changed
importers. Rev 2 puts a space at `<br>`, keeps asides and drops page numbers; rev 3 drops asides
again. The maps come from a test-local LCS aligner, which the author accepted until the production
aligner exists (LESE-109). The test checks that every anchor lands on the right words:
- position and a reading session;
- highlights the re-importing app moves;
- highlight edges inside deleted text, which snap and are flagged;
- a bookmark on a split word, which snaps and is flagged;
- a buddy comment, shown on rev 2 for the host and on rev 1 for the buddy;
- a push from an app released before revisions, which the server translates;
- the 1 → 2 → 3 chain;
- a copy holder who never pushes again, raised from rev 1 to rev 3 by the server alone.

**10 of 10 pass. With an identity map in place of the aligner, 9 of 10 fail**, so the test proves the
remap and is not tautological.

The ESP32 part of the drill's AC was deferred out of the drill and has since shipped:
**LESE-72.8 (commit 27610103) keeps the ESP32's word across revisions**. The local fluss gate skips the
drill (it needs `DATABASE_URL`); CI's sync-merge job runs it against Postgres. Its recorded 10/10
is from commit 0a87756c, before LESE-72's close round (2e6199b8) changed the remap code it uses.

## Format requirements for E1 (LESE-85)

These come from the gate and are binding on the book format and importer:
1. **Ruby** as an inline mark, with base and annotation text both kept in the word stream; vertical
   writing as a block or section direction hint.
2. **MathML** as an atomic block. Its text stays in the stream, but it renders as one MathML Core
   element and is not tokenized line by line in the view.
3. **Tables** as table blocks with header cells and colspan / rowspan (plan D2), never flattened.
4. **Verse**: line groups that keep line breaks and indent levels i1–i3 (plan D2), never merged into
   paragraphs.
5. **Headings out of band** in the markup, never as in-band `#` lines. Markup is fixed per
   (origin, revision), and a markup-only change is an identity revision (ADR-0006).
6. **Tokenizer v2 covers U+0060** before any book is imported under v2 (LESE-221). The gate's set
   proved coverage only for the symbols it contained, so LESE-221 widened to the audit: v2 now keeps
   every Unicode 16 `\p{S}` code point as a word (commit 3ac90c1f).
7. The fidelity suite (LESE-85.6) adds an A/B pair for each of 1–4 and an InDesign-style
   class-italics fixture, which the gate set missed.

## The author's answers that settle this gate

| Ticket | Question | Answer |
|---|---|---|
| 80.1 d-1 | Is GO on the headless 1x/4x columns enough, without a Pixel or Boox run first? | yes: "Yes, headless is enough (Recommended)" |
| 80.2 d-1 | Should the U+0060 backtick fix become its own ticket? | yes: "Yes, own ticket (Recommended)" → LESE-221 |
| 80.2 d-2 | Do ruby, MathML, tables and verse stanzas as first-class format nodes count as fixable format work, so the A/B miss reads as GO with fixes? | yes: "Yes, GO with fixes (Recommended)" |
| 80.2 d-3 | A human A/B judge besides the model judge? | no: "No, model judge is enough (Recommended)" |
| 80.4 d-1 | Should LESE-221 amend tokenizer v2 (re-pin the golden hash, update CONTEXT.md) rather than become a v3? | yes: "Yes, amend v2 (Recommended)" |
| 80.4 d-2 | Should LESE-92 depend only on LESE-85.1, so the renderer can start while the importer is built? | yes: "Yes, narrow to 85.1 (Recommended)" |

## Re-estimate of the 3.0 epics

The plan's rule is to estimate at roughly double the gut feeling. The pace reference is per git:
2.0 took about 5.5 weeks and 2.1 about 4. The gate removes the biggest risk (drift, renderer
performance). It does not shrink the long tail: the carry-over table still has about 18 "must" rows
over a reader of about 26k lines.

| Epic | Ticket | Gut feeling | Estimate (×2) | What moved it |
|---|---|---|---|---|
| Book format + importer | LESE-85 (6 subtasks) | 3–4 weeks | **6–8 weeks** | Up: ruby, MathML, tables and verse are first-class; CSS pass and never-drop-text are proven, so the rest is breadth over formats |
| New renderer | LESE-92 (11 subtasks) | 4–5 weeks | **8–10 weeks** | Down on risk: the scroll and page layouts and section rendering exist as a spike (~1.1k lines). The breadth stays: decorations, overlays, input, RSVP / read aloud, typography, labs flag |
| Position model | LESE-103 (5 subtasks) | 2 weeks | **4 weeks** | Down: the controller and its driver scenarios exist; catch-and-flick and a database round trip join the harness |
| Book upgrade pipeline | LESE-109 (4 subtasks) | 2–3 weeks | **4–6 weeks** | Down slightly: revisions, remap and copy catch-up shipped in LESE-72; the aligner (LESE-109.1) is the core new work |
| 3.0 leftovers | LESE-134 (idea) | 1 week | **2 weeks** | Unchanged: D8 limits, ESP32 v2 serializer, paginator audit, e2e in CI + device checklist |
| Device pass (Pixel, Boox) | inside LESE-92 ac-2 | — | **1 week** | New: the gate skipped devices, so the first device run lands inside E1 |

**Total: about 25–31 weeks of work** for one author with agents, partly in parallel: LESE-103 can start while LESE-85 is under way, and so could the first LESE-92
subtasks: LESE-92 now depends only on LESE-85.1 (80.4 brief d-2). A 3.0 release around **mid-2027**
is realistic; earlier only if the labs flag dogfooding (D6) finds no position regressions on the
first pass. Sequence: LESE-221 → LESE-85.1 (format spec, with the requirements above) → LESE-103.1
and LESE-92.1–92.3 → the rest of LESE-85 → LESE-109 → LESE-92 breadth → device pass → flip.

## Records

- ADR-0005: Text-first, an own Lesefluss book format (D1)
- ADR-0006: The book format and book revisions (D2, D2b)
- ADR-0007: Tokenizer versions and the sync capability gate (D3)
- ADR-0008: An own renderer without virtualization (D4)
- ADR-0004 and CONTEXT.md "Content origin": the correction the plan asked for (D2b, last bullet) is
  already in place. LESE-72 removed the claim that the origin "survives tokenizer changes", and both
  now say that equal origin keys compare only at the same content revision, which also covers the
  tokenizer version. This round adds links to ADR-0006 and ADR-0007.
