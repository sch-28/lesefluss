# ADR-0006: The book format and book revisions

Date: 2026-11-19
Status: Accepted (amended 2026-11-21 by LESE-85.1: format v1 and how markup syncs; 2026-11-24 by LESE-248: no generated version column)

## Context

ADR-0005 commits to an own book format. Two questions follow: what the format holds, and what
happens when the importer improves. It changed about ten times between May and November 2026, and
every change that adds or fixes text renumbers the words.

Today three offset units coexist: `WordIndex` speaks UTF-8 bytes, ADR-0003 chunks in code points,
and the DOM speaks UTF-16. Word-keyed side structures (`chapters`, `linkRanges`, `imageAnchors`)
live beside the content. Today's importer injects `# <TOC label>` heading lines into the text and
glues words across `<br>`.

The E1 gate (`docs/e1-gate-report.md`) tested both parts:
- **Fidelity (LESE-80.2):** a never-drop-text importer with a computed-style pass lost 0 of 18.1M
  reference characters on 20 distinct reflowable EPUBs and kept every styled character. A blind A/B found structural losses:
  ruby, MathML, tables and verse lines. In-band `#` headings broke Pro Git's code.
- **Revisions (LESE-80.3):** a book re-imported through a 1 → 2 → 3 chain kept its position,
  highlights, bookmark, session, buddy comment and copy holders on the right words. With an identity
  map, 9 of 10 checks fail. The ESP32 keeps its word across revisions since LESE-72.8.

## Decision

**The format is canonical text plus markup.** The canonical text (`book_content.content`) stays the
word stream, tokenized by the book's [tokenizer version](../../CONTEXT.md#tokenization-rule)
(ADR-0007). Markup is a separate, versioned, synced structure keyed to `TextOffset`s:
- **Offsets are UTF-16 code units**, one branded `TextOffset` type, never bytes in the format.
- **Blocks:** paragraph, block quote, list item, definition list, verse line group
  (line breaks, indent levels i1–i3), drama (speaker and line), epigraph, aside, preformatted / code,
  table (header cells, colspan / rowspan), MathML (atomic), figure (image, caption, intrinsic width
  and height), scene break, footnote definition, alignment and direction hints, writing mode (horizontal, vertical-rl, vertical-lr), and a generic block for anything
  unknown. Blocks nest, each inside its parent's range.
- **Inline marks:** emphasis, strong, small caps, superscript, subscript, code, strikethrough,
  external (http(s) only) and internal links, footnote reference, language span, **ruby**, and
  horizontal-in-vertical (tate-chu-yoko).
- **Headings are markup**, never in-band `#` lines in the text. Headings, chapters, image anchors
  and printed page breaks are out-of-band lists in the markup, not blocks.
- **Forward compatible:** a `formatVersion`; an unknown block renders as a paragraph and an unknown
  mark is ignored. Old clients ignore the markup and show plain paragraphs.
- **Footnotes and tables stay in the word stream.** RSVP may skip them; skipping is presentation only.
- **Progress stays `word / wordCount`** everywhere, so the ESP32, old and new clients agree.
- **Images sync with the book**, downscaled and content-addressed.

**Invariants:**
- **Never drop text.** An unknown element becomes a generic block and its text stays in the stream.
  Every import writes a report of unknown elements and lost structures.
- **Render invariant.** A rendered section's DOM text, minus nodes marked non-canonical, equals its
  canonical slice.
- **Marks come from the CSS cascade**, not only from tags. Sections are loaded into a sandboxed
  iframe without `allow-scripts` and their computed styles are read.

**Book revisions.** A better import of an existing book is a new
[content revision](../../CONTEXT.md#content-revision) of its
[content origin](../../CONTEXT.md#content-origin), never a new copy:
- From revision 2 on, content is fixed per (origin, revision). The comparability key is
  (`originKey`, revision); the revision also covers the tokenizer version.
- Markup is fixed per (origin, revision) too. A change to the markup alone (the upgrade
  pipeline's styling pass) is a new revision whose text is unchanged: an identity revision, one
  equal run over every word with the same content hash. It needs no anchor remap and no device
  re-upload, and does not by itself withhold the book from clients without `book-revisions`
  (LESE-109, LESE-222.6). A device that holds the text gets no text with it, so the markup must
  travel apart from the revision catch-up (LESE-85.1).
- Each bump stores a revision map (equal runs of words from the previous revision) per origin. The
  server remaps every anchor of a row in the same push: position, highlights, bookmarks, session
  start / end / furthest and goal start words. An anchor in deleted text snaps to the nearest
  surviving word, and a snapped highlight or bookmark is flagged.
- Content is compare-and-set: a push never replaces content with a lower revision.
- Copies follow their origin; clients without `book-revisions` never receive a book whose text
  changed after revision 1.
- The ESP32 position is mapped at its seam and the book re-uploaded.
- An upgrade is opt-in ("Upgrade book") and origin-wide (LESE-109).

**Format v1 (LESE-85.1).** The spec is the types in `packages/core/src/book-format/`
(`BookMarkup`, `BOOK_FORMAT_VERSION`). It also holds `parseBookMarkup` (the lenient reader, with the
forward-compatibility rule), `serializeBookMarkup` and `checkBookMarkup` (the server's intake check).
- **MathML is data,** a tree of allowlisted tags and attributes, never a markup string. A renderer
  builds it with `createElementNS` and never parses another account's HTML.
- **Sync** exchanges markup only with clients that declare `book-format:v1`. A client without it
  gets the same books as before markup existed, and markup never withholds a book; only the content
  quota it reports counts the markup.
  - Markup is stored only with the content it belongs to (`sync_books.markup` jsonb; no generated
    column, which would rewrite the whole table when added).
  - It arrives with the content of a newer revision, or at the same revision with a replaced text;
    either replaces the stored markup, and without markup clears it. A re-upload of the same
    text never changes it.
  - A capable client gets the markup with the content, and also alone when it holds the text at an
    older revision than the row (an identity revision).
- **Intake check:** the server checks shape, sizes, nesting depth, offsets (inside the text, never
  inside a surrogate pair), link schemes and the MathML allowlist. It drops fields it does not
  know, and keeps only the kind and range of a block or mark of a kind it does not know. A known
  kind with a value it does not know fails the check. A format version must fit a
  Postgres integer, and a link must be a plain http(s) URL with a host, without
  control, zero-width or bidi characters.
  Markup that fails is dropped and the book keeps its text, so one bad book never stops a push.
- **Copies and quota:** share copies and copy catch-up carry the markup, and the content quota
  counts its bytes.
- **Legacy columns:** `chapters` and `link_ranges` stay written for older clients until a later
  release drops them.

## Reasons

- **One coordinate space.** UTF-16 offsets are what DOM Ranges and `caretPositionFromPoint` speak,
  and they do not depend on the tokenizer, so a tokenizer change remaps losslessly.
- **The fidelity gate showed what must be first-class.** Ruby, MathML, tables and verse are named
  blocks and marks, because flattening them loses meaning without losing text (the author's ruling,
  LESE-80.2 brief d-2).
- **Out-of-band headings** keep the word stream equal to the book's text; in-band markers turned
  code comments into headings in the gate.
- **Revisions keep identity.** A new copy per import would lose buddy-read identity, highlights,
  sessions and goal links over the years. The drill showed the remap holds through a chain and for
  copy holders who never push.

## Consequences

- The format needs a versioned spec and types first (LESE-85.1), with the gate's format
  requirements: ruby, MathML, tables, verse, out-of-band headings.
- One shared aligner (LESE-109.1) produces revision maps, enrichment of existing books and the
  tokenizer v1 → v2 remap. The drill's test-local LCS aligner stands in until it exists.
- `chapters`, `linkRanges` and `imageAnchors` fold into the markup.
- Text the old importer dropped cannot be added to an old book without a revision that changes
  its text. Styling and structure for the text a book already has arrive as an identity revision,
  which does not hide the book from any client.
- A small slice of object storage arrives with 3.0 for images.
- The revision drill needs `DATABASE_URL`, so the gate does not run it yet.
- A book the old importer wrote keeps its in-band `# ` heading lines through a styling (identity)
  revision, since its text cannot change there; the reader hides a marker the markup places a heading
  after. Only a text-changing revision (Upgrade book) drops them.
- A syncing device's revision goes through the server first and is taken in only once admitted; a refusal carries an open reason code that older clients read as
  a plain refusal, so a new code never fails a push.
- A signed-out device revises at its own revision number and keeps a local record with the map; the
  first pull after sign-in pushes it as the next revision, takes it in, holds it, or aligns the
  device to the account's text. Until then the book and its anchors and sessions stay home.

## Not revisiting

Architecture passes should not re-propose:

- Byte or code-point offsets in the format.
- A separate note stream for footnotes (a second coordinate space).
- Headings as in-band text markers.
- A re-import as a new copy of the book instead of a revision.
- Fuzzy matching of positions at read time instead of revision maps.

Reopen only if: a format version cannot be kept forward compatible, or revision maps prove unable to
carry anchors for a class of importer changes.
