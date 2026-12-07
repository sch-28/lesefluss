# ADR-0005: Text-first, an own Lesefluss book format

Date: 2026-11-19
Status: Accepted

## Context

The legacy reader flattens every book to plain text at import. It loses symbols (tokenizer v1 drops
Cyrillic, Greek, CJK and most symbols), styling (the importer reads no CSS) and structure (tables,
asides, figures, verse lines). Its scroll view guesses paragraph heights and samples the position
from the screen, which, with sync and read aloud, produced about 20 bug tasks in one week after months in production.

Two directions were weighed on 2026-10-31 (in the 3.0.0 release plan, kept outside git, §3 D1, §4):

- **A third-party rendering engine** (Readest's foliate-js fork) rendering the original EPUB. This
  gives exact publisher CSS and fixed layout. It needs the original file on every device, an
  alignment layer between what is shown and the stored [word positions](../../CONTEXT.md#word-position)
  (ADR-0002), and hardening against publisher HTML and scripts. Every connected system (ESP32 /
  rsvpnano, RSVP, read aloud, search, glossary, sync, buddy reads, sharing) would sit on a second
  coordinate space.
- **Option C: stay text-first** with an own format (canonical text plus markup) and an own renderer.

The E1 gate (`docs/e1-gate-report.md`, LESE-80) tested option C's riskiest assumptions: a renderer
with zero drift and good performance, an importer that loses no text, and revisions that keep every
anchor. It passed, with named fixes.

## Decision

**Lesefluss stays text-first.** Every format is converted at import into the Lesefluss book format:
the canonical text (the word stream, as today) plus markup (ADR-0006). An own renderer draws the
canonical words (ADR-0008). No publisher HTML is ever rendered, and the original file is never
needed for rendering.

## Reasons

- **Positions live in the format, not in the DOM.** The renderer draws the canonical words, so there
  is no alignment layer between view and storage. The gate's renderer prototype held drift at 0 in
  every scenario on both books.
- **The same rich view on every device.** The markup syncs with the book, so web, desktop, shared
  copies and buddy partners see it without the original file.
- **Small storage and sync.** Text plus markup is a few percent bigger than today's text.
- **Every connected system stays on the word stream.** The ESP32 still gets plain text generated from
  the same stream; RSVP, read aloud, search, stats and buddy reads keep working unchanged.
- **Nothing executable reaches the reader.** Book scripts never run, at import or in the reader.
- **Fidelity is good enough.** The gate's importer lost 0 of 18.1M reference characters and kept 100% of styled
  characters. Its structural misses (ruby, MathML, tables, verse) are format work, which the author
  accepted as fixable (LESE-80.2 brief d-2).

## Consequences

- Given up: exact publisher CSS, fixed-layout EPUB, comics and original PDF pages in the text
  reader. Fixed-layout EPUBs are refused at import with a clear error. PDFs and comics can come later
  as separate viewers (plan D9).
- Importer fidelity is the hardest ongoing cost. Every new format is an importer into the same
  format, held by the fidelity suite (LESE-85.6).
- Reader fonts need broad glyph coverage, because publisher fonts are no longer embedded.
- Existing books keep their canonical text: no position, session, highlight, goal, server or BLE
  migration. Better imports reach them only as a new revision (ADR-0006).
- ADR-0002 stays fully valid: the word position is the canonical unit, now over a richer format.

## Not revisiting

Architecture passes should not re-propose:

- Rendering the original EPUB with a third-party engine (foliate-js, Readium, epub.js) as the main
  reader.
- Rendering publisher HTML or CSS directly.
- Requiring the original file for rendering.

Reopen only if: fixed-layout or comic books become a main use case for the text reader, or the
fidelity suite shows a class of real books whose text the format cannot represent.
