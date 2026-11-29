# ADR-0007: Tokenizer versions and the sync capability gate

Date: 2026-11-19
Status: Accepted (amended 2026-11-24 by LESE-248: what a push's highlight and glossary lists delete)

## Context

ADR-0002 made the [word position](../../CONTEXT.md#word-position) canonical, so the
[tokenization rule](../../CONTEXT.md#tokenization-rule) is load-bearing: every client rebuilds
`WordIndex` locally, and two copies of a book compare positions only when they tokenize the same
text the same way (ADR-0004). The original rule folds text to an ASCII/Latin-1 approximation and drops
what it cannot fold. Cyrillic, Greek, CJK and most symbols fall out of the word stream. That is the
likely source of the author's "missing symbols".

Changing the rule renumbers words. A book tokenized under a new rule that reaches a 2.x client
(through sync, a share or a buddy read) would get different word numbers there. ADR-0002 shipped with
no min-version gate, so nothing stopped that.

LESE-72 built the groundwork on the 3.0.0 branch; no released app has it. The E1 gate's fidelity test (LESE-80.2) measured
tokenizer v2 on 17.2M letters, digits and symbols across Latin, Cyrillic, CJK, MathML and code: 99.99997% of letter,
digit and symbol code points land inside a word. The 6 misses are lone backticks (U+0060), which are
missing from `V2_SYMBOL`.

## Decision

**The tokenizer is versioned per book, and sync gates on what a client can read.**
- Each book stores `tokenizerVersion`. It changes only with the content, and a share copy carries
  its source's version.
- Version 1 is today's rule. Version 2 keeps every script, symbol-only tokens and the original
  spelling. It has self-contained, deterministic rules: one word per CJK ideograph and kana, and
  explicit attach rules for brackets and quotes. It does not use `Intl.Segmenter`, whose output
  depends on each engine's ICU data.
- A version is frozen once a book or a released client uses it: a golden test pins its word
  stream, and a change after that needs a new version.
- A sync client lists what it reads in `X-Sync-Capabilities` (`tokenizer:v2`, `book-revisions`). The
  server withholds a book a client cannot read, with everything tied to it. A client that sends no
  header reads version 1 only.
- A tokenizer change for an existing book is a [content revision](../../CONTEXT.md#content-revision)
  (ADR-0006) and goes through the same remap.
- **New imports through the book-format importer are version 2 (LESE-85.7)**
  (`IMPORT_TOKENIZER_VERSION`): the app's file and URL imports (since LESE-302 every one; pasted text stays legacy), and the
  articles the extension saves through the server once `ARTICLE_BOOK_FORMAT=on`. That server
  switch is off by default, so the server keeps writing the legacy importer's version 1 text until
  3.0 clients are out. The legacy importer stays on version 1
  (`LEGACY_IMPORT_TOKENIZER_VERSION`), existing books keep theirs until their owner moves them: Upgrade book from a kept
  original, or, without one, adding the missing symbols, which counts the stored text again under
  version 2 as a revision (LESE-109.6). Nothing re-tokenizes a book without the owner's tap. This supersedes the first plan of switching only once most clients
  could read it: the gate keeps such a book from a 2.2 client instead. Web serial chapters stay on version 1 for good
  (`CHAPTER_TOKENIZER_VERSION`): every device fetches and counts a chapter itself, and a device that
  knows only version 1 must land on the same words.
- **The U+0060 gap (LESE-221) is closed before any book is tokenized under version 2**, by import or
  by a re-tokenizing revision, together with every other `\p{S}` code point (Unicode 16) that
  `V2_SYMBOL` missed. Version 2 is frozen by its golden test, but at the time no book and no released
  client used it, so LESE-221 amends version 2 and re-pins its golden hash, with CONTEXT.md
  saying so, rather than adding a version 3 (the author's answer on LESE-80.4's brief, d-1).
- **A lone surrogate counts as U+FFFD under version 2 (LESE-222.7)**, the character storage turns
  it into, so a book's word count is equal before and after a round trip. Still before any use, so
  this second in-place amendment re-pins the golden hash too; version 1 is unchanged.
- Device folding stays at the device seam: the ESP32 gets its plain text and rsvpnano gets the app's
  word list.

## Reasons

- **Positions stay portable.** Equal (origin, revision) means an equal tokenizer version, so word
  positions compare exactly across copies, devices and buddy reads.
- **Old clients stay correct.** Withholding is safer than letting an old client renumber a book it
  cannot tokenize.
- **Deterministic beats engine-dependent.** `Intl.Segmenter` would give different words on
  different WebViews and browsers, which breaks the canonical unit.
- **The gate measured it.** On the gate's book set, coverage is complete except one range. That
  says nothing about symbols the set did not contain: other `\p{S}` code points are missing from
  `V2_SYMBOL` too, and the in-place amendment is the cheap moment to add them.

## Consequences

- A book tokenized under version 2 is invisible to clients up to 2.2 until they update. With `ARTICLE_BOOK_FORMAT=on` that includes every article saved through the extension from then on.
- Legacy version 1 books with mostly dropped characters can be re-tokenized once, as a revision.
- Once version 2 is in use, every tokenizer change is a new version plus a revision, never an
  in-place change. LESE-221 and LESE-222.7 are the only in-place amendments, made before any use.
- ADR-0002's "no min-version gate" is superseded for tokenizer versions: the gate is a capability,
  not an app version.
- A push speaks for the highlights and glossary entries it leaves out only on the books it lists
  (glossary also for entries of no book); a missing list deletes nothing. A client up to 2.2 sends
  an empty list also with that sync off, so an empty list counts only from a client with
  `book-revisions`: on 2.2 the account's last highlight or entry deleted comes back (LESE-248).
  A client sends a list only while its toggle is on and its last pull merged that list, so a
  delete made with the toggle off comes back. A 2.2 client still pushes its unmerged list after
  its toggle goes back on, which deletes what other devices added on the books it lists; the
  server cannot tell that push apart until 2.2 is gone.

## Not revisiting

Architecture passes should not re-propose:

- Changing a tokenizer version in place once a book or a released client uses it.
- `Intl.Segmenter` or any engine-dependent segmentation for the canonical word stream.
- An app-version gate in place of capabilities.

Reopen only if: a script or symbol class turns out to need a rule that version 2 cannot express
(then version 3), or a device needs words that cannot be produced at its seam.
