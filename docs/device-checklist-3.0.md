# 3.0 device checklist

Every open device item for 3.0, once, grouped by device.
Each line: steps, expected result, source ticket.
Tick a line only after you ran it on the device.

## Before you start

- After `pnpm e2e:app`, run `pnpm run sync` before `cap run`: e2e:app leaves a `/app/` web build in `dist` and a bare `cap run` installs a blank app.
- Build: `pnpm --dir apps/capacitor run sync`, then `pnpm --dir apps/capacitor exec cap run android`. A debug build lets chrome://inspect attach to the WebView.
- New reader: tap the version line in Settings 7 times (or open Settings > Reader with `?labs=1`), then Settings > Reader > Labs > New reader on. Only the vite dev server is unlocked by itself; an APK from `pnpm run sync` needs the taps.
- Diagnostics: Settings > Diagnostics > Anonymous diagnostics on, so the reader events reach the server (needs a build with a sync URL).
- Test book: `Morning Star - Pierce Brown.epub` in the repo root, plus one illustrated EPUB, one with footnotes, tables and lists.

## Pixel (Android, current WebView)

### Build and install

- [ ] Release build on Capacitor 8.5.3 (`pnpm run sync` first): import a book, read, sign in. All work. (LESE-228.3)
- [ ] Update from a 2.x install with illustrated EPUBs: the library opens, images moved, an open reader survives the update. (LESE-85.11)
- [ ] After the update: `adb shell run-as app.lesefluss ls files/originals` shows `<sha>.epub` files and `files/books/` is gone. (LESE-109.5)
- [ ] Open a book in the first 8 s after the update: it opens. (LESE-109.5)
- [ ] Import an EPUB: its row has `original_sha256` and `importer_version = 1` (pull the DB over adb run-as). (LESE-109.5)
- [ ] Import the same EPUB twice, delete one: the original file stays; delete the other: it is gone. (LESE-109.5)
- [ ] Every local migration a 2.x install runs on update, 0062 to 0072, applies on native SQLite: the app starts, no db_write_error. (LESE-85.1, LESE-103.9, LESE-109.5)
- [ ] Android boot scripts run, no flash of the unstyled app on start. (LESE-134.6)

### Page layout and decorations

- [ ] Page mode on a long book: pages fill, a heading never ends a page. (LESE-92.3)
- [ ] Font size change, rotate, resize in page mode: the same word stays on screen. (LESE-92.3, LESE-92.19)
- [ ] Quick page turns with animation on, then off: no blank page, no skipped page. (LESE-92.19)
- [ ] A long chapter in page mode whose pages are wider than 20,000 px together: falls back to scroll-moved pages, turns still work. (LESE-92.19, LESE-92.18)
- [ ] Page mode on the Android compositor: no texture glitch on turn (the will-change layer on `.lf-pages .lf-reader`). (LESE-92.18)
- [ ] Highlights in light, dark and sepia: right colours, text-decoration drawn (`::highlight`). (LESE-92.4)
- [ ] Goal line and badges after a relayout (font change, rotate): on the right word. (LESE-92.5)
- [ ] Reading ruler: the band sits on the reading line; hidden after a fling or a TOC jump. (LESE-92.26)
- [ ] Ruler and highlight at a hyphenated line end (justify on): on the right line. (LESE-92.18)
- [ ] Open a book and wait for the webfont swap: the word does not move. (LESE-92.8)
- [ ] Illustrated EPUB: images show, no layout shift when they load. (LESE-85.10)
- [ ] Book styling on the Android WebView: alignment, indents, styles; a fixed-layout EPUB shows the toast. (LESE-85.2)
- [ ] Phone glyph fonts: symbols render, no tofu. (LESE-85.13)
- [ ] "Add missing symbols" at 390 px width: fits. (LESE-109.6)

### Input

- [ ] Long-press a word: selection starts. (LESE-92.6)
- [ ] Two-finger tap: toggles pause. (LESE-92.6)
- [ ] Select in page mode: no jump to another column (readium #325). (LESE-92.6, LESE-134.3)
- [ ] Selection: the native menu and the app's selection bar do not overlap; both are reachable. (LESE-92.6)
- [ ] Drag a selection handle past the page edge: the page turns and the selection extends. (LESE-92.6, LESE-92.18)
- [ ] Long-press an image: no WebView freeze (WebView 148). (LESE-92.21)
- [ ] Tap a footnote: the popup opens. (LESE-92.9)
- [ ] Tap an internal link: browse jump, Back and Read from here work; a link tap never turns the page. (LESE-92.9)
- [ ] Volume keys in page and scroll mode, with invert; change speed in RSVP; released to the system during read aloud; ignored while a sheet is open. (LESE-92.22)
- [ ] End of a serial chapter: reading on opens the next chapter. (LESE-92.22)
- [ ] Real finger fling in scroll mode, tap to stop, catch and flick: the saved word is the one at rest. (LESE-103.3)
- [ ] Touch during a jump's landing: the user input wins, nothing jumps back. (LESE-103.7)

### Modes and back

- [ ] Android back closes a selection, RSVP, read aloud, search and browse first, then leaves the reader. (LESE-92.7, LESE-92.14, LESE-92.15)
- [ ] Manual fullscreen on and off. (LESE-92.15)
- [ ] Native read aloud: the view follows the spoken word. (LESE-92.7)
- [ ] During read aloud, scroll by hand: it detaches, the position does not move. (LESE-92.7)
- [ ] Leave the reader mid read aloud: the position mirrors the spoken word. (LESE-92.7)
- [ ] Read aloud, background the app, let it speak a few sentences, tap Stop in the media notification, reopen the app: the reader shows the last spoken word, and scrolling then moves and saves the view's word. (§17 I23, LESE-240, LESE-134.3)
- [ ] Resume after RSVP: the reader opens at the RSVP word. (LESE-92.13)
- [ ] Search, jump to a hit, Back: nothing saved. (LESE-92.13)
- [ ] Wake lock holds the screen on in RSVP and is released on leaving RSVP or the book. (LESE-92.22)
- [ ] Browser read aloud with real voices (web build in Chrome on the phone). (LESE-92.23)

### Position across app life

- [ ] Swipe the app away during read aloud, reopen: at the spoken word. (LESE-103.4, LESE-103.10)
- [ ] `adb shell am force-stop app.lesefluss` mid-read, reopen: at the last word. (LESE-103.4, LESE-103.8)
- [ ] App update while read aloud runs: reopens at the spoken word. (LESE-103.4)
- [ ] Rotate during read aloud: the position holds. (LESE-103.4)
- [ ] An old book with wordCount 0 and a pending position: opens at that position. (LESE-103.4)
- [ ] Kill mid-write: the torn write is restored to the last good word. (LESE-103.8)
- [ ] Clock an hour ahead, read, set it back: no position lost. (LESE-103.9)
- [ ] First launch offline: no push before the first pull. (LESE-103.10)
- [ ] Sign out and in with the reader open: the position stays. (LESE-103.10)
- [ ] Book detail: set a position; it reaches the other device. (LESE-103.10)
- [ ] RSVP pause: the word reaches the other device. (LESE-103.10)
- [ ] Two devices, push an older position: the Undo hint shows. (LESE-103.5)
- [ ] A book imported before 3.0 keeps its position; Upgrade book keeps the word. (LESE-85.7, LESE-109)
- [ ] "Your place is saved." shows, and the last-read book leads Home after leaving the reader. (LESE-134.7)
- [ ] Settings at 200% system text: fits. (LESE-134.7)
- [ ] Signed in, read book A in the new reader, open book B, swipe the app away mid-save; cold start and wait for the first sync without opening A: A's last word is on the server. The start writes A's entry before the first push (L19, LESE-231). (LESE-134.3)

### Import, backup, upgrade

- [ ] Unknown, oversized and zip-bomb EPUBs: rejected with a report; the report row fits at 390 px. (LESE-85.3)
- [ ] TXT, MD, HTML and an outlined PDF: chapters show. (LESE-85.4)
- [ ] Backup export: the share sheet opens. Restore on a fresh install: books, highlights, positions back; a styled book with figures looks as before. (LESE-85.12, LESE-134.3)
- [ ] Restore an old v1 backup: works. (LESE-85.12)
- [ ] Restore a backup from a newer app version: refused with a message. (LESE-85.12)
- [ ] Open a legacy EPUB that has an original and no images, wait about 3 s: the images appear, the position holds. (LESE-109.2)
- [ ] Re-import a slightly different edition: the attach offer shows; after attach the images appear, the position holds, nothing is duplicated. (LESE-109.2)
- [ ] Re-download a Gutenberg or Standard Ebooks book you have: not imported twice, the original is kept, images attached, the position holds. (LESE-109.2)
- [ ] With Diagnostics on, each trigger above sends a `book_upgrade` event. (LESE-109.2)
- [ ] An old EPUB with its original gets styling. (LESE-109.3)
- [ ] Upgrade book signed out, then sign in: the upgrade syncs. (LESE-109.4)
- [ ] Second phone signed in to the same account: the upgraded book arrives with styling. (LESE-109.3)
- [ ] Time the aligner on a 1.2M-word book: at most 15 s. (LESE-109.1)
- [ ] Web serials on a 2.2 and a 3.0 device: both read them; a 2.2 device gets v1. (LESE-85.9, LESE-85.7)
- [ ] A pulled article with `ARTICLE_BOOK_FORMAT=on` (test server only): opens with styling. (LESE-85.8)
- [ ] Upgrade cards in sepia, high-contrast and e-ink themes: readable. (LESE-109)
- [ ] Web app (Chrome): an import keeps its original in OPFS `/lesefluss/originals` (DevTools > Application). (LESE-109.5)

### Flags and social

- [ ] Seven taps on the version in a release build: the Labs row shows. (LESE-92.12)
- [ ] Remote flag sends a book back: it opens in the legacy reader at the same word. (LESE-92.11)
- [ ] Legacy reader on a book-format book: opens and reads. (LESE-92.24)
- [ ] Signed in: buddy markers and the live board show in the new reader. (LESE-92.20)

## Boox e-ink / old WebView

Note the WebView version (Settings > Diagnostics) on the line before you start.

- [ ] Labs reader opens and reads at all on the device. (LESE-92.1)
- [ ] Page mode: no page-turn animation on e-ink. (LESE-92.3)
- [ ] E-ink theme: the "Scroll layout" button reads right. (LESE-92.3)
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

## ESP32 / rsvpnano

- [ ] Send a v2 book uploaded before LESE-134.1: re-sent once, the position stays, no re-send on reconnect. (LESE-134.1)
- [ ] Re-send after Upgrade book: maps to the same word. (LESE-109.4)
- [ ] RSVP on the device with legacy `# ` headings: reads right. (LESE-109.6)
- [ ] Device ahead of the phone: syncs like a reader move. (LESE-103.10)
- [ ] Pair the ESP32, open the book in the new reader in scroll mode, then in page mode; read ahead on the device: the reader follows with no toast, and the device keeps its word, the page start is not pushed back (§17 I16). (LESE-227, LESE-134.3)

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

## Budgets

Thresholds are pre-registered in LESE-80.1. A miss by 2x or more with no fix in the layout is a no-go and reopens ADR-0008; the flip waits (LESE-134.3).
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
- Read each: `adb shell dumpsys meminfo app.lesefluss` and `adb shell dumpsys meminfo <renderer pid>`, line `TOTAL PSS`.
- Before each reading, collect garbage: DevTools Memory > the bin icon.
- Reading 1: after the book opened.
- Then scroll or page through 30 sections (chapters), and take reading 2. Growth = reading 2 minus reading 1.

### Font change with about 30 sections mounted

- After the 30 sections above, change the font size once.
- DevTools Performance, record across the change, read the time until the next painted frame.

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
