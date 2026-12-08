# 3.0 device checklist

Every open device item for 3.0, once, grouped by device.
Each line: steps, expected result, source ticket.
Tick a line only after you ran it on the device.

## Before you start

### Which build

- Most lines: the dev build. `pnpm --dir apps/capacitor build:dev-app --server <origin> --install`. It installs as `app.lesefluss.dev` beside the release app, is a debug build (chrome://inspect attaches to its WebView), and opens every book in the one reader, as the release build does. In the adb commands below, use `app.lesefluss.dev` for it.
- `--install` runs a bare `adb install -r`, which fails with two devices attached. Then build without `--install` and run `adb -s <serial> install -r apps/capacitor/android/app/build/outputs/apk/debug/app-debug.apk` per device (`adb devices` lists the serials).
- Release build only for: the update from 2.x (it must replace the installed `app.lesefluss` with the same signature), the R8 and Capacitor 8.5.3 line. Take it from the internal Play track: the AAB from `pnpm --dir apps/capacitor build:aab` does not install over adb. Every build opens every book in the one reader (LESE-302).
- After `pnpm e2e:app`, run `pnpm --dir apps/capacitor run sync` before any `cap run`: e2e:app leaves a `/app/` web build in `dist` and a bare `cap run` installs a blank app.

### Which server

- Without a server: build the dev build with `--server https://lesefluss.app` and stay signed out: every line that needs no account runs. With Diagnostics on, its telemetry lands in the production `telemetry_events` table.
- With the 3.0 staging server: lines marked **(staging)** need an account on a 3.0 server: sign-in and sync, ESP32 sync, figures over R2, buddy markers. Build with `--server <staging origin>`; the server needs `LESEFLUSS_ALLOW_DEV_APP=true` or the dev build cannot sign in. Production (2.2) cannot take these: the dev app cannot sign in there and a 2.2 server has no R2.

### Other

- Diagnostics: Settings > Diagnostics > Anonymous diagnostics on, so the reader events reach the server the build names.
- Test book: `Morning Star - Pierce Brown.epub` (not in the repo; any long EPUB of 150k+ words does), plus one illustrated EPUB, one with footnotes, tables and lists.

### Emulator pass (LESE-134.14)

An Android emulator (Pixel profile, WebView 124, dev build against a local 3.0 server) ran this list first. **Emulator: ok.** marks a line it passed, **Emulator: fail** one it failed. Those lines still need the phone only where WebView 157, real touch or e-ink matters. An unmarked line was not run on the emulator: some it cannot show (e-ink, audio heard, TalkBack by ear, BLE, the release build), many it could but this pass did not reach; the device pass walks all of them. The report is `~/.cache/fluss/lese-evidence/emulator/00-emulator-pass.md`.

### New since the last device pass

Check these first, on the Pixel and the Boox.

- [ ] At rest the progress bar is a thin 3 px line over the text, no empty band under it; a tap on the text shows the full bar. Full strength in e-ink and high contrast. (LESE-245, LESE-247)
- [ ] A tap on the resting line shows the bar only: no word under it is tapped, nothing is saved. (LESE-250)
- [ ] A word tap saves that word without scrolling the text. (LESE-244) **Emulator: ok.**
- [ ] While browsing (after a contents jump or a link), a tap on a word or beside the text saves nothing; Back still returns, Read from here saves. (LESE-250) **Emulator: ok for a contents jump saving nothing and Read from here saving** (a word tap while browsing not run).
- [ ] Hold a finger on the text, let the app lose the touch end (notification shade pulled down mid-press), come back: the next scroll moves and saves normally, nothing sticks. (LESE-250)
- [ ] A tap on a highlight opens its colours, note and delete; a glossary word opens its entry; the time left shows in the bar. (LESE-237) **Emulator: ok for the highlight tap and the time left** (glossary-word tap not run).
- [ ] The More menu holds what the header has no room for; RSVP has one play control. (LESE-236)
- [ ] At large text the title hides in the header; the browse strip lies under the header, over no line of the first line's letters. (LESE-242, LESE-277)
- [ ] Close a footnote popup and the image viewer: focus is back on the text (TalkBack reads from there). (LESE-242, LESE-246)
- [ ] A Contents, search or link jump in scroll layout shows its heading or line just below the browse strip, not under it; Read here right away saves that word, Back shows the saved word at the very top. (LESE-278)
- [ ] **(staging)** Switch sync off in Settings and on again: highlights and glossary entries are all still there, on this device and on the other one. (LESE-248) **Emulator: ok.** Local server, web /app as the other device.
- [ ] `/link` on the website: a warning sentence, no tick box. (LESE-246)
- [ ] Page layout: a swipe left or right turns the page; a swipe selects no text, and a slow drag or a long press after a short drag does not turn the page by accident. (LESE-252)
- [ ] Settings > General, reader mode RSVP: a book opens in RSVP. With a keyboard (web, or a Bluetooth keyboard), Space plays and pauses, the arrow keys step words. (LESE-252)
- [ ] Fullscreen on, then leave it with its own button and with Android back: the bars come back, the word stays. (LESE-252)
- [ ] Tap a word, tap it again: the second tap opens the dictionary. (LESE-252) **Emulator: ok.**
- [ ] A web serial chapter: the previous and next chapter buttons open the neighbouring chapters. (LESE-252)
- [ ] Read aloud: skip back and forward, speed, sleep timer (minutes and end of chapter) and the voice choice each change what you hear on the device. (LESE-253)
- [ ] RSVP with Listen on: play speaks the book and the RSVP word follows the voice; pause, then leave RSVP: the reader shows the last spoken word, and reopening the book keeps it. Listen off stops the voice. (LESE-261)
- [ ] Read aloud paused, browse elsewhere, Listen from here: the voice starts reading there. (LESE-261)
- [ ] A toast (e.g. "Your place is saved.") never covers the read-aloud controls or the progress bar. (LESE-255)
- [ ] Rotate to landscape and back with a selection open and with the image viewer open: the selection bar and the viewer's close button stay inside the safe area (notch, gesture bar). (LESE-255)
- [ ] The reader's header buttons are easy to hit (44 px targets), also at large system text. (LESE-255)
- [ ] A TXT of a few thousand lines with no blank lines between paragraphs: it opens, scrolls smoothly and pages without a stall. (LESE-256) **Emulator: ok.**
- [ ] An old book whose chapter headings have no literal "# " in the text: the headings still show as headings. (LESE-256)
- [ ] Add book: tap Description with the keyboard up: the field sits above the keyboard and the bottom bar. Same on Edit book. (LESE-266) **Emulator: ok.**
- [ ] Contents jump to a chapter that opens on a title image: the image is at the top; the jump saves nothing and Read from here saves the chapter's first word (LESE-275). Read-aloud reaching that chapter keeps its word in view and does not scroll up to the image. (LESE-266, LESE-271) **Emulator: ok.**
- [ ] Highlight popover open, search and jump to a hit: the popover is closed after the jump. (LESE-266)
- [ ] An EPUB made for Kindle (Morning Star): each image shows once, not twice in a row. (LESE-266) **Emulator: not run** (the emulator crashed on app launch); unit-tested only.
- [ ] Import an EPUB whose part pages hold only an image (Morning Star): Contents lists every part and every chapter the book's navigation names. Books imported before keep their old Contents. (LESE-266) **Emulator: not run** (the emulator crashed on app launch); unit-tested with fixtures in both importers.
- [ ] Read aloud, Stop: the media notification goes away and `adb shell dumpsys media_session` shows no PAUSED session. (LESE-266) **Emulator: ok** (STOPPED, inactive, no notification).
- [ ] Start the app twice after the originals move: logcat shows no error about `files/books`. (LESE-266) **Emulator: ok.**

### Page books, comics and file sync

Page books, comics and file sync (LESE-264.8). Lines marked (3.1) ship with comics and file sync in 3.1 (the LESE-263 cut of 2026-11-26); run them with the 3.1 pass, not for 3.0. More page-view lines live with their device: PDF page view, Text and Pages, zoom, slider, scanned-PDF import and restore (LESE-262.3 to 262.7, 262.21, 262.27) under Pixel > Import, backup, upgrade; fixed-layout EPUB and double page (263.4 to 263.6, all 3.1) under Pixel > Page layout and decorations; PDF pages on e-ink (262.1) under Boox; the large-file, budget and renderer lines under Import, backup, upgrade and Budgets.

- [ ] A PDF with its page map in page view: Contents lists its chapters; one shows its page as a jump (strip, Back, saves only on Read here or reading on); a chapter on a page with no text moves there without browse or save. (LESE-278)
- [ ] (3.1) Import a CBZ comic (plain zip, from the Files app, where it may show as a zip): it lands as a page book with its first page (or ComicInfo's front cover) as the cover, ComicInfo's title, series and number, and opens in page view at page 1; turn 20 pages fast, `dumpsys meminfo` stays flat; leave at page 12 and reopen: page 12. A 1 GB CBZ imports with "Importing a large file" and a rising %; a password-protected one says "Password-protected comics aren't supported". (LESE-263.1)
- [ ] (3.1) Import a CBR comic on the Pixel (from Files, "Open with" and "Share to"): "Importing a large file" with a rising %, then a page book with title, cover and pages in order like a CBZ; About this file says "CBZ (from CBR)"; no .cbr and no `.part` left in the app's files (`run-as app.lesefluss.dev ls files/originals`). A 300 MB CBR: time and `dumpsys meminfo` peak recorded. Cancel halfway leaves no book and no part. A password-protected, a split one (named .part1.cbr) and a RAR named .rar each say why and save nothing. (LESE-263.7)
- [ ] A page book's menu has Export file: the share sheet (Pixel) or download (web) gives the original file under the book's title; a book whose file is not on this device says so. A backup's books, bookmarks and sessions JSON names a page book's places Page N of M. (LESE-278, LESE-262.8)
- [ ] Backups with page books (Pixel): Settings > Export with a few scanned PDFs: the zip holds each book's file; with files past the backup's size limit, Export says "N files not included" and names them. Restore that zip on a fresh install: each included page book opens on its page; one left out opens on the missing-file screen with Add the file. (LESE-264.7)
- [ ] **(staging)** A scanned PDF (a page book), read to page 12 on one device, then sync the other: it shows the same cover, "Page 12 of N" and, at the last page, Finished. (LESE-262.29)
- [ ] **(staging)** Both devices offline: turn the page book to page 20 on one and to page 15 on the other, a minute later; sync both: both show page 15, the later turn, and neither goes back on reopen. 3.0 has no reading-direction setting, so the direction merge is unit-tested only (case matrix C9l). (LESE-262.29)
- [ ] **(staging)** A 2.x build signed in to the same account never lists the page book, and syncing it changes nothing on the 3.0 device. (LESE-262.29)
- [ ] **(staging)** On the second device the synced page book has no file: opening it says "This file isn't on this device" and "Your place, page 12 of N, is kept."; Add the file with a different PDF says it is a different file and nothing changes; Add the file with the same PDF shows Adding the file, then page 12 drawn. (LESE-264.2)
- [ ] **(staging)** Import the same scanned PDF normally on the second device instead: the import notice offers Attach, and after it the library still has one copy, opening at page 12. (LESE-264.2)
- [ ] (3.1) A long strip (webtoon CBZ) on the Pixel, zoomed to the maximum: scroll the strip top to bottom; it stays smooth and `dumpsys meminfo` stays within the page view's memory budget (Budgets > Memory), no blank or crashed page. (LESE-319)
- [ ] (3.1) Page look on a scanned PDF and a comic (Aa > More page options > Page colours): Dark turns a text page light-on-dark and leaves a picture page in its colours; Sepia tints only text pages; dragging Contrast and Page brightness changes the page live and both are kept after reopening; the page and the place never move. On the Boox only Contrast shows. (LESE-283)
- [ ] **(staging)** Import one scanned PDF on both devices before either syncs, read each a bit, sync both: the library asks "You already have this book"; Keep one leaves one book at the further page with both devices' bookmarks, the same on the other device after sync; Keep both does not ask again. (LESE-264.2)
- [ ] (3.1) **(staging)** Book details of a page book (emulator): Sync this file shows the size and the free sync space; turned on it shows Preparing, then Uploading with the MB rising, then Synced; the second device then shows the pages. The reader stays smooth while a 300 MB file uploads. (LESE-264.4)
- [ ] (3.1) **(staging)** Mid-upload: swipe the app away and start it again, the row continues from the MB it had (logcat shows no part 1 again); airplane mode shows Paused · no connection, and leaving airplane mode continues the upload on its own. (LESE-264.4)
- [ ] (3.1) **(staging)** A file bigger than the free sync space: turning it on says Not enough sync space with the numbers, See what uses it opens Settings › Cloud storage; turning a Synced file off leaves the book readable on the device. (LESE-264.4)
- [ ] **(staging)** After Keep one on device A, read further in the merged-away copy on device B (and add a bookmark) before B syncs, then sync B: B shows one book at the further page with that bookmark, and so does A after its next sync. (LESE-282)
- [ ] A page book's book page and long-press menu show no Listen, RSVP, Search, Share with friend or Send to device; its Reader / Mark finished / Edit entries still work. (LESE-262.8)
- [ ] **(staging, two accounts)** Start a buddy read on a comic whose file is synced: a friend without it joins, gets the comic, Download fetches the file and it opens; a friend with the same file joins with her own book; each sees the other's page percent; Mark as finished on the page after the last page shows Finished. (LESE-268.4, LESE-339)
- [ ] In a page book, tap the header bookmark on page 12: Contents > Bookmarks lists "Page 12 of N"; tapping it from page 30 shows page 12 with the browse strip and its way back, and the card still reads "Page 30 of N" until you turn on; tapping the ribbon again on page 12 removes it. (LESE-262.8)
- [ ] After a page-book sitting: Stats counts its time; its session detail shows "Page a → Page b" with no Words, Speed or Mode; the library length filter and Words sort leave the page book out; the finished share card shows Time, Days, Pages. (LESE-262.8)
- [ ] (3.1) A tall webtoon CBZ, Aa > Layout > Scroll: it scrolls from page to page; a fast fling while pages load does not jump; leave mid-page and reopen: the same spot within the page; switch to Single and back: the same page. On the Boox a tap on the left or right third, or a swipe up or down, steps one screen at once with a tenth of the last one kept. (LESE-263.2)
- [ ] (3.1) A manga CBZ (ComicInfo Manga=YesAndRightToLeft): forward is on the left for taps, arrow keys and the slider; Aa > More page options > Direction changes it and keeps the page; **(staging)** the direction picked on one device shows on the other after sync. (LESE-263.3)
- [ ] (3.1) **(staging)** The second device opens a page book whose file is synced: the missing-file screen offers Download with the size; Downloading counts up with Cancel, Cancel goes back to the offer and leaves no file in `files/originals`; downloading again opens at the synced page, not page 1. Airplane mode mid-download shows the broken-off text with Try again; offline the button reads Connect to download. (LESE-264.5)
- [ ] (3.1) **(staging)** Settings > Sync > Cloud storage while signed in with synced files: the breakdown line (Books and covers, Synced files) and the Synced files list, long titles on two lines; Stop syncing takes a row off and the numbers drop; a book deleted with a synced file frees its space after the next sync. (LESE-264.6)
- [ ] (3.1) **(staging)** A comic imported from a .cbr on the Pixel, synced, then opened on a second Android device: Add the file with the same .cbr links it up at the synced page; a CBZ of the same comic does not link to it. On the web the same book's Add the file says to open it in the Android app, and picking a .cbr on the web imports nothing and says CBR comics import in the Android app only. (LESE-263.9)

## Pixel (Android, current WebView)

### Build and install

- [ ] Release build on Capacitor 8.5.3, R8 on: import a book, read, sign in (staging). All work. (LESE-228.3)
- [ ] Release build over a 2.x install with illustrated EPUBs: the library opens, images moved, an open reader survives the update. (LESE-85.11)
- [ ] After the update: `adb shell run-as app.lesefluss ls files/originals` (release build; `app.lesefluss.dev` on a dev build) shows `<sha>.epub` files and `files/books/` is gone. (LESE-109.5)
- [ ] Open a book in the first 8 s after the update: it opens. (LESE-109.5)
- [ ] Import an EPUB: its row has `original_sha256` and `importer_version = 2` (pull the DB over adb run-as). (LESE-109.5) **Emulator: ok.**
- [ ] Import the same EPUB twice, delete one: the original file stays; delete the other: it is gone. (LESE-109.5)
- [ ] Every local migration a 2.x install runs on update, 0062 to 0072, applies on native SQLite: the app starts, no db_write_error. (LESE-85.1, LESE-103.9, LESE-109.5)
- [ ] Android boot scripts run, no flash of the unstyled app on start. (LESE-134.6)

### Page layout and decorations

- [ ] Page mode on a long book: pages fill, a heading never ends a page. (LESE-92.3)
- [ ] Font size change, rotate, resize in page mode: the same word stays on screen. (LESE-92.3, LESE-92.19) **Emulator: ok for rotate** (font size and resize not run).
- [ ] Quick page turns with animation on, then off: no blank page, no skipped page. (LESE-92.19)
- [ ] A long chapter in page mode whose pages are wider than 20,000 px together: falls back to scroll-moved pages, turns still work. (LESE-92.19, LESE-92.18)
- [ ] Page mode on the Android compositor: no texture glitch on turn (the will-change layer on `.lf-pages .lf-reader`). (LESE-92.18)
- [ ] Highlights in light, dark and sepia: right colours, text-decoration drawn (`::highlight`). (LESE-92.4)
- [ ] Goal line and badges after a relayout (font change, rotate): on the right word. (LESE-92.5)
- [ ] Reading ruler: the band sits on the reading line; hidden after a fling or a TOC jump. (LESE-92.26)
- [ ] Ruler and highlight at a hyphenated line end (justify on): on the right line. (LESE-92.18)
- [ ] Open a book and wait for the webfont swap: the word does not move. (LESE-92.8)
- [ ] Illustrated EPUB: images show, no layout shift when they load. (LESE-85.10)
- [ ] Book styling on the Android WebView: alignment, indents, styles. (LESE-85.2)
- [ ] (3.1) A fixed-layout EPUB with a picture page whose picture is missing shows the toast. (LESE-263.5)
- [ ] (3.1) A fixed-layout manga EPUB of page pictures: imports with its title and cover, opens as pages in spine order, right to left when the package says so; long-press or drag on a page opens no image menu. (LESE-263.5)
- [ ] (3.1) A fixed-layout EPUB with text pages (a children's book or cookbook): its text pages show as laid out with the book's own fonts and pictures, turn, zoom and pair like picture pages; a tap on a link in a page does nothing; with the network inspector open, opening the book loads nothing remote; a text page that names no viewport size says in its box that it can't be shown while the others still turn. (LESE-263.6)
- [ ] (3.1) Double page on a tablet in landscape and on a 1280 px window: two pages side by side without a gap, the cover alone, a wide page alone; rotate to portrait: one page, the same page, nothing saved; Offset and Cover on its own re-pair without moving. (LESE-263.4)
- [ ] Phone glyph fonts: symbols render, no tofu. (LESE-85.13)
- [ ] "Add missing symbols" at 390 px width: fits. (LESE-109.6)

### Input

- [ ] Long-press a word: selection starts. (LESE-92.6) **Emulator: ok.**
- [ ] Two-finger tap: toggles pause. (LESE-92.6)
- [ ] Select in page mode: no jump to another column (readium #325). (LESE-92.6, LESE-134.3)
- [ ] Selection: Android's own menu (Copy / Share / Select all) does not show; only the app's selection bar shows, above the selection, or below it when the selection is at the top of the screen. Selecting saves or moves no position. A text field (search, note) keeps its own menu. (LESE-92.6, LESE-271)
- [ ] Drag a selection handle past the page edge: the page turns and the selection extends. (LESE-92.6, LESE-92.18)
- [ ] By hand on the Pixel: a long press selects a word in its own tint with two handles; holding and moving extends word by word and never drags or scrolls the text; each handle grows or shrinks its end; a long press on a highlight selects it whole with the handles; the bar follows the selection and closes when it leaves the screen or the reader jumps; a note keeps the selection and opens the keyboard at once. Scroll and page layout. (LESE-274)
- [ ] By hand on the Pixel (LESE-275): a slow open shows the reader's skeleton under the header, no "Loading" text and no jump when the text arrives; the header's icons sit tight, each still 44px; the header's Listen only opens and closes read-aloud (closing ends it), play and pause are in the controls, which have no X; the Aa menu has a gap under the header; RSVP controls sit above the bottom edge, clear of the text; no scrollbar in the scroll layout or in RSVP; two or three quick flings in a row keep their speed and never stop at the end of the mounted text; a toast while a sheet is open sits above the sheet; the Contents sheet's title, close and tabs have even gaps; the search field's border is whole; a glossary marker on a page's first word is whole at the left edge; a line-art image that the dark theme inverts opens inverted in the viewer, "Show original" shows it as in the book until the viewer closes, a photo has no such button; in landscape the text is the same size as in portrait at the same setting, and rotating keeps the word on screen.
- [ ] By hand on the Pixel (LESE-277): browsing shows a strip under the header (Browsing · not saved, the saved percent, Read here) and no pill at the bottom; showing and hiding it moves no line, in scroll and page layout; in page layout at the smallest and largest text size, Compact and Airy, it touches no letter of the first line; both buttons are easy to hit over the strip's full height; the selection bar, a toast, the search bar and read-aloud never cover it or sit under it. Header back or Android back while browsing asks Save this place / Keep N% / Stay in the book, each does what it says; back outside browsing leaves at once; going to the home screen, swiping the app away or killing it while browsing asks nothing and reopens at the saved place. A minute of reading on at the browsed spot saves it.
- [ ] Long-press an image: no WebView freeze (WebView 148). (LESE-92.21)
- [ ] Tap a footnote: the popup opens. (LESE-92.9)
- [ ] Tap an internal link: browse jump, Back and Read from here work; a link tap never turns the page. (LESE-92.9)
- [ ] Volume keys in page and scroll mode, with invert; change speed in RSVP; released to the system during read aloud; ignored while a sheet is open. (LESE-92.22)
- [ ] End of a serial chapter: reading on opens the next chapter. (LESE-92.22)
- [ ] Real finger fling in scroll mode, tap to stop, catch and flick: the saved word is the one at rest. (LESE-103.3)
- [ ] Touch during a jump's landing: the user input wins, nothing jumps back. (LESE-103.7)

### Modes and back

- [ ] Android back closes a selection, RSVP, read aloud, search and browse first, then leaves the reader. (LESE-92.7, LESE-92.14, LESE-92.15) **Emulator: ok.** Browse does not end on back: it asks Save this place / Keep N% / Stay in the book (LESE-277).
- [ ] Manual fullscreen on and off. (LESE-92.15)
- [ ] Native read aloud: the view follows the spoken word. (LESE-92.7)
- [ ] Fullscreen on, then rotate the phone both ways in the new reader: it stays fullscreen (no header, no system bars), and the band beside the page has the page's colour, not black or white; in light, dark and sepia. (LESE-392)
- [ ] (3.1) Settings > Reader > Screen: Keep screen on keeps the screen awake past the screen timeout while a book is open and lets it sleep after closing the book; Orientation Portrait or Landscape holds while reading and Auto returns on close. Settings > General > System theme: switch the phone's dark mode with the app open; the app follows without a restart, and a chosen theme wins. (LESE-286)
- [ ] During read aloud, scroll by hand: it detaches, the position does not move. (LESE-92.7)
- [ ] Leave the reader mid read aloud: the position mirrors the spoken word. (LESE-92.7)
- [ ] Read aloud, background the app, let it speak a few sentences, tap Stop in the media notification, reopen the app: the reader shows the last spoken word, and scrolling then moves and saves the view's word. (§17 I23, LESE-240, LESE-134.3)
- [ ] Resume after RSVP: the reader opens at the RSVP word. (LESE-92.13) **Emulator: ok.**
- [ ] Search, jump to a hit, Back: nothing saved. (LESE-92.13) **Emulator: ok.**
- [ ] Wake lock holds the screen on in RSVP and is released on leaving RSVP or the book. (LESE-92.22)
- [ ] Browser read aloud with real voices (web build in Chrome on the phone). (LESE-92.23)

### Position across app life

- [ ] Swipe the app away during read aloud, reopen: at the spoken word. (LESE-103.4, LESE-103.10)
- [ ] `adb shell am force-stop app.lesefluss.dev` mid-read, reopen: at the last word. (LESE-103.4, LESE-103.8) **Emulator: ok.**
- [ ] App update while read aloud runs: reopens at the spoken word. (LESE-103.4)
- [ ] Rotate during read aloud: the position holds. (LESE-103.4)
- [ ] An old book with wordCount 0 and a pending position: opens at that position. (LESE-103.4)
- [ ] Kill mid-write: the torn write is restored to the last good word. (LESE-103.8)
- [ ] Read on, then end the app at about 0.3 s, 1 s, 3 s and 6 s after the scroll stops: `adb shell am force-stop app.lesefluss.dev`, `adb shell am kill app.lesefluss.dev` with the app in the background, and once under memory pressure (open a heavy app or game until Android kills it). Each relaunch opens at the last word read. Once more with a long write queued (a big book, right after a page of highlights). (§17 L16, LESE-134.3) **Emulator: soak, see the report** (no memory-pressure kill, no long write queue).
- [ ] Read aloud for 10 minutes with the screen off, force-stop, reopen: at most the last 5 s of speech are lost. (§17 I14d, LESE-134.3)
- [ ] Clock an hour ahead, read, set it back: no position lost. (LESE-103.9)
- [ ] First launch offline: no push before the first pull. (LESE-103.10)
- [ ] **(staging)** Sign out and in with the reader open: the position stays. (LESE-103.10)
- [ ] **(staging)** Book detail: set a position; it reaches the other device. (LESE-103.10)
- [ ] **(staging)** RSVP pause: the word reaches the other device. (LESE-103.10)
- [ ] **(staging)** Two devices, push an older position: the Undo hint shows. (LESE-103.5)
- [ ] A book imported before 3.0 keeps its position; Upgrade book keeps the word. (LESE-85.7, LESE-109)
- [ ] "Your place is saved." shows, and the last-read book leads Home after leaving the reader. (LESE-134.7)
- [ ] Settings at 200% system text: fits. (LESE-134.7)
- [ ] **(staging)** Signed in, read book A, open book B, swipe the app away mid-save; cold start and wait for the first sync without opening A: A's last word is on the server. The start writes A's entry before the first push (L19, LESE-231). (LESE-134.3)

### Import, backup, upgrade

- [ ] Unknown, oversized and zip-bomb EPUBs: rejected with a report; the report row fits at 390 px. (LESE-85.3)
- [ ] TXT, MD, HTML and an outlined PDF: chapters show. (LESE-85.4)
- [ ] Backup export: the share sheet opens. Restore on a fresh install: books, highlights, positions back; a styled book with figures looks as before. (LESE-85.12, LESE-134.3) **Emulator: ok.** Restore over the same install, not a fresh one.
- [ ] (3.1) Share several files at once to Lesefluss (an EPUB, a PDF and a CBZ from Files): each imports one after another; past 20 files a toast names the skipped ones. "Open with" lists Lesefluss for a CBZ. (LESE-286)
- [ ] Android backup and device transfer leave out the key store: `adb shell bmgr backupnow app.lesefluss.dev` and restore on a fresh install (or a device-to-device transfer on Android 12+): books and settings come back, `run-as app.lesefluss.dev ls files/secure-store` is empty or missing, and connector keys ask to be entered again. (LESE-326)
- [ ] Restore an old v1 backup: works. (LESE-85.12)
- [ ] Restore a backup from a newer app version: refused with a message. (LESE-85.12)
- [ ] Open a legacy EPUB that has an original and no images, wait about 3 s: the images appear, the position holds. (LESE-109.2)
- [ ] Re-import a slightly different edition: the attach offer shows; after attach the images appear, the position holds, nothing is duplicated. (LESE-109.2)
- [ ] Re-download a Gutenberg or Standard Ebooks book you have: not imported twice, the original is kept, images attached, the position holds. (LESE-109.2)
- [ ] With Diagnostics on, each trigger above sends a `book_upgrade` event. (LESE-109.2)
- [ ] An old EPUB with its original gets styling. (LESE-109.3)
- [ ] **(staging)** Upgrade book signed out, then sign in: the upgrade syncs. (LESE-109.4)
- [ ] **(staging)** Second phone signed in to the same account: the upgraded book arrives with styling. (LESE-109.3)
- [ ] Time the aligner on a 1.2M-word book: at most 15 s. (LESE-109.1)
- [ ] Web serials on a 2.2 and a 3.0 device: both read them; a 2.2 device gets v1. (LESE-85.9, LESE-85.7)
- [ ] **(staging)** A pulled article with `ARTICLE_BOOK_FORMAT=on`: opens with styling. (LESE-85.8)
- [ ] Upgrade cards in sepia, high-contrast and e-ink themes: readable. (LESE-109)
- [ ] Web app (Chrome): an import keeps its original in OPFS `/lesefluss/originals` (DevTools > Application). (LESE-109.5)
- [ ] Kill the app (swipe it away) during the import of a large PDF or EPUB (300 MB on the Pixel, the largest you have on the emulator): on the next start the book is either there and opens, or not in the library; `run-as` shows no file in `files/originals` other than `<sha>.<ext>` and at most one `incoming-*.part`, which is gone a day later. (LESE-264.1)
- [ ] Update an install that has pre-3.0 imports: about 10 s after start the logcat shows the legacy move, the start and the first page are not slower, and each moved row has `original_sha256` (pull the DB). (LESE-264.1)
- [ ] Web app in a browser that refuses persistent storage (Firefox private window, or Chrome with the site not installed and little use): Settings > On the web ends with "This browser may delete stored book files". (LESE-264.1)
- [ ] Import a PDF of 400-500 MB with selectable text on the Pixel: the strip shows "Importing a large file" with a rising %, the app stays usable, `dumpsys meminfo app.lesefluss` stays under 1 GB, and `sha256sum` of the picked file equals the row's `original_sha256` and the name in `files/originals`. Then Cancel a second one halfway: no new file and no `incoming-*.part` in `files/originals`, nothing in the library. (LESE-262.2)
- [ ] Web app (Chrome) with the same PDF: imports with progress, the file lands in OPFS `/lesefluss/originals` under its hash; a 150 MB EPUB is refused with "File too large to import"; in a browser that refuses persistent storage the import warns "This browser may clear stored files". (LESE-262.2)
- [ ] Back up the library with that 400-500 MB PDF in it on the Pixel: the backup finishes without a crash and holds the PDF's file, which is under the backup's 500 MiB cap for a PDF; a restore opens the book with its pages. (LESE-262.2, LESE-264.7)
- [ ] Open that large PDF in page view (Aa › Read as › Original PDF) and jump to the last page: it shows as fast as the first; turn fast for 20 pages, `dumpsys meminfo` stays flat. Delete the stored file under `files/originals` while the book is open and turn on: "This file can't be shown on this device" with the way back to text, no crash. (LESE-262.25)
- [ ] Memory of the full backup and of "Preparing pages", with the 424 MB text PDF (`text-400.pdf`, 880 pages) in a library of about 140 books, on the dev app (a debug build: its bridge log is on). Find the renderer as in "Memory after open" under Budgets and sample it every 2 s with `while true; do adb shell dumpsys meminfo <renderer pid> | grep "TOTAL PSS"; sleep 2; done`; note the value before, the peak and the value 10 s after. Pass, for each of (a) and (b): the peak is at most 300 MB above the value before, and 10 s after the step ends it is within 50 MB of the value before. (a) Settings › Export › Back up: the bar moves while the PDF goes in (no 75 s stand at "Book 137 of 139") and, once "Backup ready" shows, memory is released (before: 200 → 981 MB peak, 811 MB held while "Backup ready" showed). Share the file, restore it on the emulator: same books and places as a backup made before this fix. (b) Open a PDF imported before 3.0 in Pages so "Preparing pages N / 880" runs: write the peak next to the 819 MB before; the reader stays responsive (Back works during the pass). (LESE-294)
- [ ] Page view budgets on the Pixel, with a 300-page scanned (image) PDF and a text PDF of 450-500 MB, each imported fresh and opened in Aa › Read as › Original PDF. Write each number next to its budget:
  - import time from Add to library to the book in the library: at most 60 s for the text PDF at the cap (twice the desktop suite's 30 s: the spike measured the phone about 2x slower);
  - first page after opening: at most 1.5 s;
  - after 50 fast turns, `adb shell dumpsys meminfo app.lesefluss`: TOTAL PSS and the Graphics line each within 20% of their value after the first page (the spike saw Graphics near 211 MB while paging);
  - no renderer loss: `adb logcat -d | grep "renderer gone"` is empty.

  (LESE-262.26)
- [ ] (3.1) Comic budgets on the Pixel, each book imported fresh: a 200-page CBZ of scans (about 1600 x 2400 a page), a webtoon CBZ in Aa › Layout › Scroll, a fixed-layout picture book (an EPUB with text pages) and a 300 MB CBR. Write each number next to its budget:
  - first page after opening: at most 1.5 s;
  - after 50 fast turns (and, for the webtoon, a 30 s fling down and back up), `adb shell dumpsys meminfo app.lesefluss`: TOTAL PSS and the Graphics line each within 20% of their value after the first page;
  - the CBR's conversion time, from picking the file to the book in the library: at most 120 s (the 200 MB CBZ path in the suite is about 15 s on desktop; the conversion writes the whole archive once more);
  - the CBR: `dumpsys meminfo` sampled every 2 s while "Importing a large file" runs (the conversion runs in its own process, so sample every app.lesefluss process): the peak at most 300 MB above the value before, and within 50 MB of it 10 s after the book is in the library;
  - no renderer loss: `adb logcat -d | grep "renderer gone"` is empty.

  (LESE-263.8)
- [ ] Forced renderer loss with a book open (Android 8 or later): open a book, turn to a page, wait 3 s, then kill the renderer (`adb shell am crash` does not reach it; with root, `kill -9` the `sandboxed_process` pid, or use the spike harness's memory-heavy page). The app comes back on its own within about 3 s with the same book open where you left it, at most the last 2 s of turns lost. With Diagnostics on, the server's `telemetry_events` gets one `renderer_restart` whose `extra` holds only `reason`. A second loss within 30 s closes the app, and the next start opens the library or your auto-open choice, not the book. Android 7 (API 24-25) has no callback for this; nothing to check there. (LESE-262.26)
- [ ] Open an older PDF with text (imported before this build) in page view for the first time: "Preparing pages N / M" counts up at the top of a page you can already turn (turns save nothing yet), then goes away and the saved place's page shows, or the page you turned to stays; the book's position and reading stats are unchanged (Stats, and the Text view opens at the same word). Open it again: no preparing line. (LESE-262.3)
- [ ] A PDF with text, in the text reader at a word mid-book: Aa › Read as › Original PDF opens the page that holds that word, a short bar beside its line for about 2 s (no fade with Reduce motion or on the Boox, where it simply goes). Turn one page, Aa › Read as › Text: the text opens at that page's first word. Switch back and forth a few times without turning, leave: Stats and the library card show the same place and no new session. A page that is only a figure (no text): "Reading here won't move your place in the book." with a close button; leave and reopen, the same figure page shows; turn onto the next text page and the place moves again. (LESE-262.27)
- [ ] Aa on a PDF with text shows "Read as: Text | Original PDF" as the second row with a one-line hint under it (TalkBack reads "Read as", then "Text" or "Original PDF" and the hint), in both views; an EPUB has no Read as row and keeps Spacing. A freshly imported PDF opens as Original PDF. Pick Text, back to the library, reopen: text, at the same place. Delete the stored file under `files/originals` and reopen: the book opens as text, Aa says "Read as · the original PDF is not on this device" and the switch cannot be used. (LESE-262.4)
- [ ] A PDF in page view on the Pixel: pinch a page to about 300 % and pan around it; it is blurry for a moment while pinching, then sharp at the same place on release; a drag pans and never turns. A double tap goes to 200 % and back. Tap forward through the zoomed page: it pans down, then to the next column, then turns. Rotate while zoomed: the same part of the page stays in view. Aa › Fit › Width, leave and reopen: still Width; back to Text and Pages: the book's place unchanged throughout (Stats and the library card). On the Boox a double tap does nothing. With a mouse (Chrome, 1280): the bar shows − 100% +, Ctrl + and Ctrl − zoom, Ctrl 0 goes back. (LESE-262.5)
- [ ] A zoomed comic or PDF page on a WebView below 158: a drag that starts mostly sideways or mostly downwards keeps to that axis for its first few pixels before it pans diagonally (the browser's scroll-axis-lock dead zone); accepted, newer WebViews pan diagonally from the start. (LESE-347, LESE-350)
- [ ] A PDF in page view: drag the bar's slider: a bubble shows "12 / 200" and the page changes only on release, with the browse strip; Read here saves it, back returns to the saved page. With TalkBack, swipe up and down on the slider: one page each, read as "Page 12 of 200". Tap "12 / 200", type 150, Enter: page 150 with the browse strip; type 900: "This book has pages 1 to 200" and nothing moves. Slider to a later page, then type the number of a figure-only page: the figure shows with "Reading here won't move your place", no browse strip, and the saved place is unchanged. (LESE-262.6)
- [ ] Import a scanned PDF with no text (emulator): it lands in the library with its cover; the import report says "Imported as pages: no text to read aloud or search" and never "No text was lost." Open it: page view, with no Text switch or Read as text; the book menu has no reader choice. Turn ten pages slowly and quickly: each turn saves (the card reads "Page 11 of N"), no browse strip; a contents or slider jump browses as on any PDF. Kill the app mid-book and reopen: the same page. Read a minute or more: Stats shows the time with no words or speed. Turn onto the last page: it saves, the book does not finish; turn once more: the end page offers Mark as finished, which moves it to Finished. (LESE-262.7, LESE-262.28, LESE-339)
- [ ] That scanned PDF on page 11: send the app to the background for a minute and bring it back, then turn to page 12 and kill the renderer as in the forced renderer loss above: both times the same page shows, the card reads the page you left, and Finished stays off. Back up the library and restore that backup on the same install: the book is still pages, on the same page, with the same page count. A PDF with text in page view gives the same results on its text place. (LESE-262.21: case matrix C9q, C9r, C9t)

### Sign-in and social

- [ ] **(3.1, Play-signed release build, website with `/auth/app-callback` deployed)** Sign in from the app in Chrome 137 or newer: an Auth Tab opens and the app is signed in on return, no page left in the browser. (LESE-272)
- [ ] **(3.1, same build)** Sign in with a browser that has no Auth Tab (Firefox as default browser): the app is signed in on return, or the page "Returning to Lesefluss…" shows and one tap on Open Lesefluss signs it in; the browser's address bar shows no `#code=`. (LESE-272)

- [ ] **(3.1, website with `/pair` deployed)** Connect another device: Settings > Your storage on the desktop or a browser shows a code; the phone's camera opens the QR in the app (or the website's Open in Lesefluss), the code is filled in, both show the same check word. Send and receive both ways; a connection that was Not connected here is connected and tested afterwards; a plain-http one asks again. No on either device ends both. A code left for 5 minutes shows "Code expired" on both, a late scan too. (LESE-364)

- [ ] Release build: Settings > Reader has no Labs row, and seven taps on the version change nothing. (LESE-302.6)
- [ ] **(staging)** Signed in: buddy markers and the live board show in the reader. (LESE-92.20) **Emulator: ok.**
- [ ] **(staging)** Buddy-read discussion, in scroll and page mode: ticks on the open progress bar open the thread; Tab and Shift+Tab reach the ticks. (LESE-254.1) **Emulator: ok.** Scroll mode, touch only.
- [ ] **(staging)** Comment markers on a narrow phone (360px), on a paragraph whose last line is full: the marker sits at the column's right edge below it, never over words, and the next paragraph moves down to make room, also with Compact spacing; a tap on it opens the block's thread and does not turn the page or move the position. (LESE-254.2, LESE-271)
- [ ] **(staging)** TalkBack reaches the comment markers of the blocks on screen as "N comment(s), at …" buttons and opens the thread. (LESE-254.2)
- [ ] **(staging)** Select a passage: Comment posts it to the thread; Highlight then Share shows Share at once and sends it. The position does not move. (LESE-254.3) **Emulator: ok.**

## Boox e-ink / old WebView

Note the WebView version (Settings > Diagnostics) on the line before you start.

- [ ] The reader opens and reads at all on the device. (LESE-92.1)
- [ ] Page mode: no page-turn animation on e-ink. (LESE-92.3)
- [ ] A PDF's pages (Aa › Read as › Original PDF): turns without animation or flash, the page stays black on white, never inverted. (LESE-262.1)
- [ ] E-ink theme: the Layout choice (Scroll, Page) in Appearance reads right. (LESE-92.3)
- [ ] Highlights and text-decoration in the oldest supported WebView (Chrome 111). (LESE-92.4, LESE-134.3)
- [ ] Highlight colours in the e-ink theme. (LESE-92.4)
- [ ] Ruler: outline only in e-ink and high-contrast. (LESE-92.26)
- [ ] Long-press a word on a WebView below Chrome 128 (no caretPositionFromPoint): the word-at-point fallback selects the right word. (LESE-134.3, ADR-0008)
- [ ] Font change, rotate in page mode: the word stays. (LESE-92.3)
- [ ] A WebView without oklch(): the old-WebView notice shows, not a broken app. (LESE-134.6)
- [ ] Volume keys turn pages. (LESE-92.22)
- [ ] Budgets: see below, Boox column. (LESE-80.1, LESE-134.3)

## TalkBack

Run with TalkBack on, on the Pixel. Check the tree with uiautomator where speech is unclear.

- [ ] Swipe through headings, lists, a table and links in a book that has them: each is announced. (LESE-92.10)
- [ ] Double-tap a link: it opens, no position is saved. (LESE-92.10)
- [ ] Turn a page, change chapter: the announcer reads it. (LESE-92.10)
- [ ] Image zoom and book links reachable and announced. (LESE-92.10)
- [ ] TalkBack scroll actions (two-finger swipe, the scroll forward and back actions from the TalkBack menu) move the text and save the word at rest, like a finger scroll. (§17 I18c, LESE-134.3)

## ESP32 / rsvpnano

Device sync goes through the account: every line here is **(staging)**.

- [ ] Send a v2 book uploaded before LESE-134.1: re-sent once, the position stays, no re-send on reconnect. (LESE-134.1)
- [ ] Re-send after Upgrade book: maps to the same word. (LESE-109.4)
- [ ] RSVP on the device with legacy `# ` headings: reads right. (LESE-109.6)
- [ ] Device ahead of the phone: syncs like a reader move. (LESE-103.10)
- [ ] Pair the ESP32, open the book in scroll mode, then in page mode; read ahead on the device: the reader follows with no toast, and the device keeps its word, the page start is not pushed back (§17 I16). (LESE-227, LESE-134.3)

## Desktop Chrome on Windows

- [ ] Scroll mode: middle-click on text to autoscroll, click to stop, once for under half a screen and once for several screens; also stop one with Esc; leave and reopen: the reader opens at the word at rest each time, nothing pulls back. A middle click on a link opens it and moves nothing. Headless Chromium covers the click stop since LESE-241; this checks Windows Chrome's own autoscroll. (§17 I4c, LESE-241, LESE-134.3)

## WebKit / iOS, not on these devices

Known audit items with no device here. Listed so they are not lost; nothing to tick for 3.0. (LESE-92.18)

- iOS 16 `document.fonts.ready`.
- WebKit leading column break.
- WebKit glyph clip.
- iOS 18 scroll clamp (page-move.ts).
- WebKit rubber-band.
- VoiceOver on the PWA (LESE-92.10).
- Safari back swipe mid-scroll: leaves at the word at rest (§17 L17).

## Budgets

Thresholds are pre-registered in LESE-80.1. A miss by 2x or more with no fix in the layout is a no-go and reopens ADR-0008; the release waits (LESE-134.3).
A metric not measured is written down as not measured.
No script measures on a device. The release gate (`pnpm --dir apps/capacitor gate:release`) measures the same metrics in desktop Chromium at 1x and 4x CPU throttle; on the devices every number below is taken by hand.
Attach chrome://inspect to the app's WebView (debug build, USB debugging on) for the console snippets.

### Open time

- Open a book cold (app killed), then from the library a second time.
- With Diagnostics on, the app reports `reader_section_open` with `extra.ms`: the time from layout to two frames painted.
- By hand: DevTools Performance, record, open the book, read the time to the first painted frame of text.
- Take 5 opens, write the median.

### Fling fps, frame p95, long tasks

The release gate's renderer-scroll-fling spec measures rAF frame gaps and long tasks during a scroll gesture. On the device, paste this in the DevTools console once. It samples each fling from touchstart until 300 ms pass without a scroll event (no `scrollend`, so it runs on WebView 111), counts only frames up to the last scroll event, and logs one line per fling. A tap that never scrolls logs nothing.

```js
(() => {
  let fling = null;
  new PerformanceObserver((l) => {
    if (!fling) return;
    for (const e of l.getEntries()) if (e.duration > 50) fling.long++;
  }).observe({ type: "longtask" });
  const finish = (f) => {
    fling = null;
    const gaps = f.gaps.filter((g) => g.at <= f.lastScroll + 20).map((g) => g.ms);
    if (!f.scrolled || gaps.length < 5) return;
    const s = gaps.sort((a, b) => a - b);
    console.log({
      fps: Math.round(1000 / s[Math.floor(s.length / 2)]),
      p95: Math.round(s[Math.floor(s.length * 0.95)]),
      longTasks: f.long,
    });
  };
  const tick = (f) => (t) => {
    if (fling !== f) return;
    f.gaps.push({ at: t, ms: t - f.last });
    f.last = t;
    if (t - f.lastScroll > 300) finish(f);
    else requestAnimationFrame(tick(f));
  };
  addEventListener("touchstart", () => {
    const now = performance.now();
    fling = { gaps: [], last: now, lastScroll: now, scrolled: false, long: 0 };
    requestAnimationFrame(tick(fling));
  }, { capture: true, passive: true });
  addEventListener("scroll", () => {
    if (!fling) return;
    fling.scrolled = true;
    fling.lastScroll = performance.now();
  }, { capture: true, passive: true });
})();
```

- Fling 5 times, one finger fling each, wait for it to stop.
- Write the median of the 5 lines for each value; long tasks are per fling.
- Or record a DevTools Performance trace of a fling and read frames and long tasks.

### Page-turn p95

- Page mode. The reader turns the page on `click`, after the finger lifts. In the console, time from the click to the painted frame:

```js
(() => {
  const times = [];
  addEventListener("click", (event) => {
    const t0 = event.timeStamp;
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        times.push(performance.now() - t0);
        if (times.length === 50) {
          const s = [...times].sort((a, b) => a - b);
          console.log({ turnP95: Math.round(s[Math.floor(s.length * 0.95)]) });
        }
      };
      ch.port2.postMessage(0);
    });
  }, { capture: true });
})();
```

- Tap the turn zone 50 times, about one tap a second. Animation on for the Pixel, off on e-ink.

### Memory after open, growth over 30 sections

- PSS, not the JS heap. The table gets the WebView renderer of the app, the process the release gate measures; write the app process next to it.
- Find the renderer: `adb shell ps -A -o PID,PPID,NAME | grep -i sandboxed`; with no other app open, it is the one that appears when you open the app.
- Read each: `adb shell dumpsys meminfo app.lesefluss.dev` and `adb shell dumpsys meminfo <renderer pid>`, line `TOTAL PSS`.
- Before each reading, collect garbage: DevTools Memory > the bin icon.
- Reading 1: after the book opened.
- Then scroll or page through 30 sections (chapters), and take reading 2. Growth = reading 2 minus reading 1.

### Font change with about 30 sections mounted

- After the 30 sections above, change the font size once.
- DevTools Performance, record across the change, read the time until the next painted frame.

### Hand measurements beyond the budgets

The release gate measures none of these (desktop Chromium, no React shell, no real book shapes). Take each once, write the number next to it; a number with no threshold is a finding to compare, not a go or no-go on its own. Renderer memory is the PSS of the WebView renderer, as above.

- [ ] Open a 1M-word EPUB, scroll and page layout, tap to text: the time, the longest task and the PSS after open (against the 150 MB budget).
- [ ] A TXT of about 100k words with one paragraph per line and no blank lines: open time, whether it renders, then a font change; in page layout, the chunk's page count and whether the line breaks show.
- [ ] A fling across 3 or more section boundaries in a styled book with justify and hyphenation on: the frame times at each boundary.
- [ ] Page layout into a chapter with 20 or more figures: the relayouts (Performance panel) and the jank right after the turn.
- [ ] 50 page turns with the full app: the turn-to-paint p95 (snippet above) and the React commit time from the Profiler.
- [ ] Read aloud for 10 minutes on the Pixel and the Boox: CPU, battery drain, and e-ink ghosting of the active underline.
- [ ] The reader idle for 10 minutes on the Boox: CPU wake-ups (the 300 ms visible-words poll).
- [ ] First open of a 2.2-imported text-only EPUB after the update: the long tasks starting about 3 s after open.
- [ ] Import an illustrated EPUB near the 64 MB image cap on a 2 to 3 GB phone: peak PSS, and whether the WebView is killed. Again for Upgrade book on a large EPUB.
- [ ] An hour of paging through an illustrated book: renderer PSS every 10 minutes.
- [ ] **(staging)** First sync on a fresh device of an account with 100 or more books: request size, time, client heap peak; on the server, `EXPLAIN ANALYZE` of `contentUsage` for that account.
- [ ] Backup and restore of a large library on the weakest phone: peak PSS.

### Result table

Fill one row per device. Write the date, build and WebView version.

| Metric | Pixel threshold | Pixel result | Boox threshold | Boox result |
|---|---|---|---|---|
| Open | ≤1500 ms | | ≤3000 ms | |
| Fling fps (median) | ≥50 | | ≥20 | |
| Frame p95 | ≤33 ms | | ≤80 ms | |
| Long tasks over 50 ms per fling | 0 | | ≤2 | |
| Page-turn p95 | ≤100 ms | | ≤300 ms | |
| PSS after open | ≤150 MB | | ≤150 MB | |
| PSS growth over 30 sections | ≤50 MB | | ≤50 MB | |
| Font change, ~30 sections mounted | ≤1000 ms | | ≤2000 ms | |

Device, build, WebView, date:

- Pixel:
- Boox:

Verdict (go / no-go per LESE-80.1):

## Spike LESE-262.22: large page books (Pixel, Boox)

Emulator numbers (WebView 124, 4 GB AVD) are in the spike report; the phone run did not happen. Each line names the emulator figure and what passes on a device. Memory is the renderer's PSS (`adb shell dumpsys meminfo <renderer pid>`). Steps 1-7 need the spike harness, which lives outside the repo (path in the LESE-262.22 tech notes), on a dev build; step 4 also needs its native probe plugin added back to the debug source set. A session with install rights runs them with `SERIAL=<device>`. Steps 8-12 are by hand.

1. Range read, 200 x 64 KB with cancel in a 500 MB file in app storage: median under 20 ms (emulator 1.2-1.9 ms), all 206, renderer growth under 30 MB (emulator +12 MB).
2. `Filesystem.readFile` with offset, 64 KB: about 10x slower than step 1 (emulator 15.7 ms; 1 MB 321 ms).
3. HEAD on the same file once: renderer grows by about the file size (emulator +530 MB). Confirms "never HEAD"; skip on the Boox.
4. Native copy + SHA-256 of a 500 MB picked file: at least 100 MB/s, app memory flat (emulator 386 MB/s).
5. pdf.js on a 300 MB scanned PDF, 64 KB chunks, 200 random turns, reopen after 150 MB loaded: renderer peak under 300 MB (emulator, reopen every 20 pages: 248 MB; 446 MB without reopen). Page turn median under 300 ms (emulator 115 ms). Then open a 1 GB scan once: does it open, and what is the peak? (sets the PDF cap above 500 MB)
6. Decode 50 pages of 2400x3400 with `resizeWidth` 1080 and 10 live: renderer peak under 200 MB (not run on the emulator; expected from 6.6 MB a page: 50 live 414 MB, 5 live full-size 303 MB). Note WebGL MAX_TEXTURE_SIZE (emulator 4096) and whether `<img>.decode()` of the 800x20000 strip throws EncodingError (flaky on the emulator).
7. 500 MB stored CBZ, 50 random pages: open under 50 ms, renderer peak under 200 MB (emulator 6 ms, 135 MB). Repeat with a 1.5 GB zip64 CBZ: same peak expected (sets the CBZ cap; files of 2 GiB or more cannot be range-read through the local server).
8. In the reader, long-press a word: does Android's floating menu (Copy / Share / Select all) cover the app's selection bar? Emulator WV124: yes.
9. Select a word, tap elsewhere: does a native toolbar stay until the next touch? Emulator WV124: no (gone after 0.4 s).
10. Open a book, then kill the renderer: on a retail phone use a memory-heavy page from the harness (`kill -9` needs root; the renderer runs under an isolated uid). The app is back on its shell in about 3 s; a second death within 30 s closes it. Emulator 2.4 s. Note whether the book's position is unchanged after reopening it.
11. Boox: repeat steps 1, 5 and 7 (the e-reader has less RAM); note where the renderer dies, if it does.
12. Boox: step 6 with 5 live pages; note the peak and any visible decode delay on the e-ink panel.

Device, build, WebView, date:

- Pixel:
- Boox:
