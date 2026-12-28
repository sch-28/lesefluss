# Third-party code

Code and assets from other projects that ship inside the app. The in-app list is
Settings > Open source licenses (`apps/capacitor/src/routes/tabs/settings/licenses.tsx`);
keep the two in step.

## PDF.js

- Package: `pdfjs-dist` 6.5.438, https://github.com/mozilla/pdf.js
- License: Apache-2.0 (`node_modules/pdfjs-dist/LICENSE`)
- Used by: the PDF importer (`packages/book-import/src/pdf/`) and the new reader's
  page view (`apps/capacitor/src/reader/pages/pdf-pages.ts`), both through
  `openPdfSession`, with scripting and `eval` off.
- Shipped as a dependency, unmodified. Nothing from it is copied into this repo.

pdf.js ships these with it, copied into the app build by `pdfjsAssets` in
`apps/capacitor/vite.config.ts`; each license is in `node_modules/pdfjs-dist/`:

| Part | License file |
| --- | --- |
| OpenJPEG (JPEG 2000 images) | `wasm/LICENSE_OPENJPEG`, `wasm/LICENSE_PDFJS_OPENJPEG` |
| PDFium JBIG2 (scanned images) | `wasm/LICENSE_JBIG2`, `wasm/LICENSE_PDFJS_JBIG2` |
| qcms (colour profiles) | `wasm/LICENSE_QCMS`, `wasm/LICENSE_PDFJS_QCMS` |
| Adobe CMaps (Asian text) | `cmaps/LICENSE` |
| Foxit standard fonts | `standard_fonts/LICENSE_FOXIT` |
| Liberation fonts | `standard_fonts/LICENSE_LIBERATION` |
| Colour profile CGATS001 | `iccs/LICENSE` |

## noble-hashes

- Package: `@noble/hashes` 2.2.0, https://github.com/paulmillr/noble-hashes
- License: MIT (copy in `apps/capacitor/src/assets/licenses/noble-hashes-LICENSE.txt`)
- Used by: the originals store (`apps/capacitor/src/services/originals/`), for the
  SHA-256 fingerprint of a file computed block by block.
- Shipped as a dependency, unmodified. Nothing from it is copied into this repo.

## pdf-lib and fontkit (Export with drawings)

- Packages: `@cantoo/pdf-lib` 2.11.1, https://github.com/cantoo-scribe/pdf-lib, and
  `@pdf-lib/fontkit` 1.1.1, https://github.com/Hopding/fontkit
- License: MIT. `apps/capacitor/src/assets/licenses/pdf-lib-LICENSE.txt` is the package's own
  LICENSE; @pdf-lib/fontkit ships no LICENSE file, so `fontkit-LICENSE.txt` is the MIT text with
  the authors from its package.json and upstream fontkit.
- pdf-lib's dependencies: fflate 0.8.4, culori 4.0.2, node-html-better-parser 1.5.9,
  html-entities 2.6.0, pako 1.0.11 (MIT and Zlib); tslib is 0BSD.
- fontkit's build inlines restructure, unicode-trie, unicode-properties, dfa, tiny-inflate, clone,
  deep-equal, buffer, base64-js, base64-arraybuffer, iconv-lite and Node's events, util and
  string_decoder (MIT), ieee754 (BSD-3-Clause) and Google's Brotli decoder (Apache-2.0); their
  notices are in `fontkit-bundled.txt` and on the licences page ("Brotli decoder", with the Apache
  text).
- Used by: Export with drawings (`apps/capacitor/src/services/export/drawings/`), loaded only
  when an export runs.
- Shipped as dependencies, unmodified. Nothing from them is copied into this repo.

## Noto fonts (notes in exported PDFs)

Notes outside Latin, Greek and Cyrillic are written with a Noto Sans face, downloaded from
jsDelivr's Fontsource mirror on the first export that needs it (pinned version and SHA-256 in
`apps/capacitor/src/services/export/drawings/fonts.ts`) and embedded, subset, in the exported
PDF. SIL Open Font License 1.1, text in `apps/capacitor/src/assets/licenses/fonts/noto-OFL.txt`.
Latin, Greek and Cyrillic notes use PDF.js's Liberation Sans, which ships already.

## Ambient sounds

The loops in `apps/capacitor/public/ambience/` are cut from the recordings below by
`apps/capacitor/scripts/build-ambience-loops.mjs`, which pins each download by SHA-256. None
of them asks for attribution; the licences page credits them all the same.

| Loop | Recording | By | Licence |
| --- | --- | --- | --- |
| `rain` | [Rain heavy 1 (rural)](https://freesound.org/s/200270/) | jmbphilmes | CC0 1.0 |
| `thunder` | [thunder](https://freesound.org/s/242735/) | hifijohn | CC0 1.0 |
| `wind` | [wind-noise.wav](https://freesound.org/s/361053/) | jorge0000 | CC0 1.0 |
| `waves` | [Sea Barcelona Beach Traffic Voices.wav](https://freesound.org/s/360578/) | jordir | CC0 1.0 |
| `stream` | [Burbling Brook](https://freesound.org/s/324591/) | hargissssound | CC0 1.0 |
| `birds` | [Spring Birds Raw (New Jersey)](https://freesound.org/s/345851/) | hargissssound | CC0 1.0 |
| `crickets` | [Crickets Chirping At Night](https://soundbible.com/2083-Crickets-Chirping-At-Night.html) | Lisa Redfern | public domain |
| `rainforest` | [Rain Sound and Rainforest.mp3](https://freesound.org/s/457447/) | INNORECORDS | CC0 1.0 |
| `underwater` | [Underwater Ambience](https://freesound.org/s/393819/) | Kinoton | CC0 1.0 |
| `fire` | [13_Fire in fireplace.wav](https://freesound.org/s/499032/) | 16FThumaF | CC0 1.0 |
| `cafe` | [370973__waweee__coffee-shop-ambience_remastered.mp3](https://freesound.org/s/453074/) | C_Rogers | CC0 1.0 |
| `train` | [Train car](https://bigsoundbank.com/train-car-s2727.html) | Joseph Sardin | CC0 1.0 |

- `train` is downloaded from BigSoundBank and `crickets` from Blanket
  (https://github.com/rafaelmardojai/blanket, commit `88127f23`, file `summer-night.ogg`);
  Blanket's `SOUNDS_LICENSING.md` lists it as public domain. No code was taken from it.
- The other ten come from Ambie, https://github.com/jenius-apps/ambie, commit `a133c879`. Its
  repo is MIT (copy in `apps/capacitor/src/assets/licenses/ambie-LICENSE.txt`), its `Data.json`
  and the Freesound pages give each recording as CC0 1.0. No code was taken from it.
- Not used: Moodist, Pixabay, BBC and Sonniss sounds (unlabelled, or a licence that bars
  passing the sound on by itself) and Blanket's CC BY and CC BY-SA files.

## Piano recordings

Each recording is a separate work under its own licence below; the app's AGPL does not cover it.
`apps/capacitor/scripts/build-music.mjs` cuts them from originals pinned by SHA-256 and writes
`apps/capacitor/src/services/ambience/pieces.json`; the app offers and credits none while that
file says `draft`. The compositions are in the public domain. Who released each recording, and in
which words, is in `apps/catalog/music-evidence/`. Musopen asks for credit and gets it.

- `bach-prelude-c-major`: Johann Sebastian Bach, Prelude in C major, BWV 846, played by Kimiko
  Ishizaka.
  Source: https://archive.org/details/bach-well-tempered-clavier-book-1
  CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
  Changes: mixed down to mono, silence trimmed, loudness levelled, encoded as MP3 in 30-second
  segments.
- `bach-goldberg-aria`: Johann Sebastian Bach, Goldberg Variations, BWV 988: Aria, played by
  Kimiko Ishizaka.
  Source: https://archive.org/details/OpenGoldbergVariations
  CC0 1.0: https://creativecommons.org/publicdomain/zero/1.0/
  Changes: mixed down to mono, silence trimmed, loudness levelled, highest peaks limited,
  encoded as MP3 in 30-second segments.
- `beethoven-moonlight-1`: Ludwig van Beethoven, Moonlight Sonata, Op. 27 No. 2: I. Adagio
  sostenuto, played by Paul Pitman, published by Musopen.
  Source: https://commons.wikimedia.org/wiki/File:Ludwig_van_Beethoven_-_sonata_no._14_in_c_sharp_minor_%27moonlight%27,_op._27_no._2_-_i._adagio_sostenuto.ogg
  Public domain (released by Musopen): https://commons.wikimedia.org/wiki/Template:PD-author
  Changes: mixed down to mono, silence trimmed, loudness levelled, highest peaks limited,
  encoded as MP3 in 30-second segments.
- `satie-gymnopedie-1`: Erik Satie, Gymnopédie No. 1, played by Robin Alciatore, published by
  Musopen.
  Source: https://commons.wikimedia.org/wiki/File:Erik_Satie_-_gymnopedies_-_la_1_ere._lent_et_douloureux.ogg
  Public domain (released by Musopen): https://commons.wikimedia.org/wiki/Template:PD-author
  Changes: mixed down to mono, silence trimmed, loudness levelled, highest peaks limited,
  encoded as MP3 in 30-second segments.
- `debussy-clair-de-lune`: Claude Debussy, Suite bergamasque: Clair de lune, played by Laurens
  Goedhart.
  Source: https://commons.wikimedia.org/wiki/File:Clair_de_lune_(Claude_Debussy)_Suite_bergamasque.ogg
  CC BY 3.0: https://creativecommons.org/licenses/by/3.0/
  Changes: mixed down to mono, silence trimmed, loudness levelled, dynamic range gently
  compressed (2:1), highest peaks limited, encoded as MP3 in 30-second segments.

## libarchive-android (CBR comics, Android app only)

- Package: `me.zhanghai.android.libarchive:library` 1.1.6, https://github.com/zhanghai/libarchive-android
- License: Apache-2.0
- Used by: `CbrConversion` in `apps/capacitor/android/app/src/main/java/app/lesefluss/`,
  which converts a picked .cbr to a stored CBZ at import.
- Shipped as a dependency, unmodified. Its native library bundles the libraries
  below. The texts are in
  `apps/capacitor/src/assets/licenses/libarchive/` and in the app's licences page.

| Bundled | Version | License |
| --- | --- | --- |
| libarchive | 3.8.1 | BSD-2-Clause |
| bzip2 | 1.0.8 | bzip2-1.0.6 (BSD-style) |
| XZ Utils (liblzma) | 5.8.1 | 0BSD |
| LZ4 | 1.10.0 | BSD-2-Clause |
| Zstandard | 1.5.7 | BSD-3-Clause |
| Mbed TLS | 2.28.10 | Apache-2.0 |
| zlib | 1.3.0.1 | Zlib |

libarchive 3.8.1 lacks the RAR reader fixes of 3.8.2 to 3.8.8; the conversion
runs in its own `:cbr` process (`CbrService`) until a newer build is available.

The RAR fixtures in `apps/capacitor/android/app/src/androidTest/assets/libarchive/`
come from libarchive's own tests (BSD-2-Clause) and are used by the device test only.

## Desktop app (Linux and Windows)

- Electron 42.11.18, https://github.com/electron/electron, MIT. Each package ships
  `LICENSE.electron.txt` and Chromium's notices in `LICENSES.chromium.html` beside
  the binary (electron-builder copies both).
- `electron-updater` 6.8.11, https://github.com/electron-userland/electron-builder, MIT.
  Bundled into the main process (`apps/desktop/dist-electron/main.cjs`) with what it
  needs at run time:

| Bundled | Version | License |
| --- | --- | --- |
| builder-util-runtime | 9.7.0 | MIT |
| debug | 4.4.3 | MIT |
| fs-extra | 10.1.0 | MIT |
| graceful-fs | 4.2.11 | ISC |
| has-flag | 4.0.0 | MIT |
| js-yaml | 4.1.1 | MIT |
| jsonfile | 6.2.0 | MIT |
| lazy-val | 1.0.5 | MIT |
| lodash.escaperegexp | 4.1.2 | MIT |
| lodash.isequal | 4.5.0 | MIT |
| ms | 2.1.3 | MIT |
| sax | 1.6.0 | BlueOak-1.0.0 |
| semver | 7.7.4 | ISC |
| supports-color | 7.2.0 | MIT |
| universalify | 2.0.1 | MIT |

electron-builder (MIT) packages the app and is not shipped in it.

The app's own licences page (Settings) does not list these yet: it is the settings screen, which gets its own UI round (LESE-126 follow-up).

## Not taken

foliate-js (MIT) was looked at for the page view's layout and gesture helpers.
Its paginator and fixed-layout renderer are bound to an iframe per section and its
DOM, so nothing was lifted; the page view's fit, page plan and tap-zone helpers
are written here.

Readest (AGPL-3.0, its foliate-js fork MIT) is cited for two platform facts: the
20,000 px transform limit in `apps/capacitor/src/reader/layouts/page-move.ts` and
the empty rect after a line-end hyphen in `layout.ts`. No code was copied.

Komga and Suwayomi were looked at as prior art for comic reading. No code was
copied.

zip.js and hash-wasm were not taken: CBZ pages are read by the app's own zip
reader (`packages/book-import/src/comic/zip.ts`) and the SHA-256 fingerprint uses
noble-hashes.

libarchive.js was not taken: CBR conversion in the browser is not built, so CBR
comics import in the Android app only.

junrar and RARLAB's UnRAR were not taken for CBR: their UnRAR licence forbids
using the code to build a RAR-compatible archiver, so it is not free.

## Reader fonts

Atkinson Hyperlegible, OpenDyslexic and Literata, each under the SIL Open Font
License 1.1; the texts are in `apps/capacitor/src/assets/licenses/fonts/`.
