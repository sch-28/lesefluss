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
