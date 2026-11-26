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

## Not taken

foliate-js (MIT) was looked at for the page view's layout and gesture helpers.
Its paginator and fixed-layout renderer are bound to an iframe per section and its
DOM, so nothing was lifted; the page view's fit, page plan and tap-zone helpers
are written here.

## Reader fonts

Atkinson Hyperlegible, OpenDyslexic and Literata, each under the SIL Open Font
License 1.1; the texts are in `apps/capacitor/src/assets/licenses/fonts/`.
