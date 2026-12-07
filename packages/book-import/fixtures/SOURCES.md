# Fidelity fixture sources

Every file in this folder is redistributable. The fidelity suite
(`src/__tests__/fidelity.test.ts`) refuses a fixture whose source is not listed
in `src/fidelity/fixtures.ts`, and the test checks that each file here is named
below.

Never add a commercial EPUB, an author's own book or anything under a
non-commercial or share-alike licence (Pro Git, CC BY-NC-SA): those belong in
the private set (`FIDELITY_BOOKS_DIR`, LESE-85.13).

## Standard Ebooks

Standard Ebooks dedicates its markup, CSS and editorial work to the public
domain under CC0 1.0 (https://creativecommons.org/publicdomain/zero/1.0/); the
texts themselves are in the public domain in the United States. Files are
copied unchanged from the `master` branch on 2026-11-21.

| File | Source |
|---|---|
| `standard-ebooks/core.css` | https://github.com/standardebooks/jane-austen_pride-and-prejudice/blob/master/src/epub/css/core.css (identical in every SE book) |
| `standard-ebooks/pride-and-prejudice/chapter-1.xhtml` | https://github.com/standardebooks/jane-austen_pride-and-prejudice/blob/master/src/epub/text/chapter-1.xhtml |
| `standard-ebooks/pride-and-prejudice/chapter-13.xhtml` | https://github.com/standardebooks/jane-austen_pride-and-prejudice/blob/master/src/epub/text/chapter-13.xhtml |
| `standard-ebooks/pride-and-prejudice/local.css` | https://github.com/standardebooks/jane-austen_pride-and-prejudice/blob/master/src/epub/css/local.css |
| `standard-ebooks/alices-adventures-in-wonderland/chapter-2.xhtml` | https://github.com/standardebooks/lewis-carroll_alices-adventures-in-wonderland/blob/master/src/epub/text/chapter-2.xhtml |
| `standard-ebooks/alices-adventures-in-wonderland/local.css` | https://github.com/standardebooks/lewis-carroll_alices-adventures-in-wonderland/blob/master/src/epub/css/local.css |

The Alice chapter names SVG illustrations that are not copied; the importer
drops an image it cannot find, which is part of what the fixture checks.

## Synthetic fixtures

Built in code by `src/fidelity/fixtures.ts` with the EPUB test builder. Their
text is written for this repo and is under the repo's licence.
