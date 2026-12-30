# CONTEXT: Domain language

Shared vocabulary for this codebase. Use these terms exactly in code, commits, PRs, ADRs, and chat. Words drift, code rots, this file is the canonical reference.

If a term you need is missing, add it here before introducing it in code.

---

## Reading

### Book

A self-contained text the user reads, or a [page book](#page-book) read as its original pages. Has metadata (title, author), a body, and optionally chapter boundaries. A `book` in the database is the lesefluss-side record. The same logical book on a device is identified by a device-specific hash.

### Library

The set of books on a given surface. The app has a library (in its local SQLite database). The rsvpnano device has its own library (on SD card). Each library has its own identity scheme. They are correlated by deterministic filenames (see *book identity mapping*).

- **Local store**: where the app keeps its SQLite database. Android: the native plugin. Web: OPFS, run in a worker. The **legacy store** is the web's older jeep-sqlite copy in IndexedDB: moved to OPFS on the first start (deleted only after the move is verified), and still used where OPFS is missing or the move failed. Where neither works (some private windows), the app shows a full-page screen explaining what to do instead of the library.

- **Library filter**: what narrows the app's library view, together with the search text. Per **facet** (status, tag, author, series, collection, rating, progress, time left, added, last read) it holds the values a book must carry one of (*included*) and the values it must carry none of (*excluded*); tags can instead require *all* included values, which falls back to *any* once no tag is included. A **Length** range in words (inclusive at both ends) sits beside the facets. Ratings file under whole stars (3.5 counts as 4); dates and progress are buckets. Shown as removable chips, also typed as search tokens (`tag:`, `in:`, `words:<50k`). Kept on the device and in the library URL (`f`), not synced. The model lives in `pages/library/filter-model.ts`.
- **Collection**: a named group of books the reader makes by hand. A book can be in several. An *ordered* collection keeps a number (#N) per book and lists by it. Synced; a removed book or deleted collection is a tombstone.
- **Collection page**: a collection's own page in the serial layout: its picture (a member's cover, a fan of up to three, or a custom image), "n / total read", Continue, description and its books and collection entries in one numbered order with read state. The shelf chip stays a library filter, not this page.
- **Collection display**: how a collection shows in the library: as a *shelf* (the default for every collection, auto-formed ones too) or as one *card* that opens its collection page while its books leave the library list (they stay in search, shelves and other cards). Card is only ever the reader's choice. _Avoid_: hidden.
- **Series collection**: an ordered collection with a series key. It forms by itself once two books name the same series in their files, or when the reader makes a new series. Later books of that series join it, unless the reader took the book out of it (a dismissal, which no import or sync undoes). Group by Series and the #N cover badge read only series collections.
- **Collection entry**: a place in a collection for a book the library does not have (`collection_entries`); "missing entry" in the UI. It has a title, the book's own series, number and volume (`bookSeriesName`, `bookSeriesNumber`, `bookSeriesVolume`), an optional file fingerprint, and its place (#N or position) as a membership has. When a matching book is in the library (same file fingerprint, else same series and number, and the same volume where both name one), it takes the entry's place once and the entry becomes a tombstone that names the book. Synced and kept in backups. _Avoid_: placeholder, missing book.
- **Reading list**: issues by series, number and volume in a reading order: a ComicRack `.cbl` file, pasted lines ("Avengers Vol. 5 #1-3", "Infinity (Event)"), or a reading-order page from an allowlisted site, which the server fetches for a signed-in user. Every source shows a preview first, naming the lines that are not issues; importing one makes a new ordered collection with one collection entry per issue; issues the library has take their place at once, the rest link up when they arrive or when a book is put in that series with that number, however it got its series (its file or Edit).
- **Smart shelf**: a saved library filter and search shown as a shelf with a live count. Three built-ins (Reading, Finished, Unrated) are not stored; the reader's own shelves sync.
- **Shelf view**: a collection's or smart shelf's own group-by and table columns, stored on it and synced, so opening it restores how it was arranged.
- **Selection**: a set of books picked for one bulk action. It survives filter and search changes, so it can be built across several views; *Select all N* adds every book in the current view, rendered or not.

### Wishlist

Titles saved from Explore without importing them (`wishlist`): a catalog book by its catalog id, or a web-novel series by its URL, each with the title, author and cover to show on a card. Saved with *Add to wishlist* on the catalog book page or the web-novel preview, and shown as a shelf on the Explore landing with a See all page. Not a book status: *Want to read* marks a book already in the [library](#library), while a wishlist title is not in it yet. Importing a title on this device, from its card or any other way, takes it off the wishlist; *Remove from wishlist* on its page or the remove button on its card takes any saved title off, also one that reached the library otherwise (by sync from another device). It syncs with sync on, with the [bookmark](#bookmark) rules for deletes: a removal is a sticky tombstone and an older client's push without a wishlist leaves it alone.

### Position

The reader's location in a book. The canonical app-side unit is **word position** — a zero-based index into the book's tokenized word stream; a [page book](#page-book) counts pages instead. The lesefluss esp32 firmware still speaks byte offsets; conversion happens at that BLE seam, not in the middle. The rsvpnano speaks word index natively. See ADR-0002.

### Word position

A zero-based index into the book's tokenized word stream. The canonical position unit across the app: `books.wordPosition`, highlights, bookmarks, reading sessions, chapter starts, and cross-device sync ship this unit for every book with text; a [page book](#page-book) ships page positions in the same fields. Convertible to a UTF-8 byte offset only via the book's `WordIndex`.

### Position unit

The unit a given surface speaks at the BLE seam. Two values exist: `"byte"` (lesefluss esp32) and `"word"` (rsvpnano, cloud sync, all app-side storage). Derived from the device descriptor (`services/devices/capabilities.ts`). Not a runtime mode for the app: the app speaks `"word"` at the seam. Separate from it, a book's own `positionUnit` (`books.position_unit`, `sync_books.position_unit`) is `"word"` or `"page"`; see [page book](#page-book).

### Page book

A book with no text, read as its original pages (a scanned PDF, a CBZ comic, a CBR comic converted to a CBZ at import, or a fixed-layout EPUB). Its **page options** (Direction, Cover on its own, Offset, and the page look: Colours, Contrast, Brightness) sync with the book; its Layout (Single, Double, Scroll) and Fit (Page, Width, Height, Original) stay per device. The page look is a display filter only, and a text PDF shown as Pages carries it too. A CBR-made comic keeps the `source_sha256` of the original .cbr, which links it up on another device. Its `positionUnit` is `"page"`: `wordPosition` is `page * 1000 + permille` into that page and `wordCount` is `pageCount * 1000`, so its last page is `position >= wordCount - 1000`; settling on it in Scroll finishes the book, in Page view the page after it offers Mark as finished (see [Finished](#finished)). It has no word features (RSVP, read aloud, search, highlights, word stats), and its bookmarks name pages. It syncs only to clients with the `page-books:v1` capability; the server merges its fields only in the row's own unit. A PDF with text stays a word book whose pages can be shown (Show: Text or Pages). Keep one merges two page books of one file: the removed book's tombstone names the kept one (`merged_into`), and a device that still holds the merged-away book carries its place and bookmarks into the kept book when it pulls.

### Word index

The precomputed mapping between a book's word positions and the underlying content. Per-book, persisted in `book_content.wordIndex`. Built once from `book_content.content` using the book's version of the [tokenization rule](#tokenization-rule). Answers: which word starts at byte N, what byte does word K start at, how many words between two positions. Invalidated (nulled) when the book's content changes.

### Tokenization rule

The canonical word-splitting rule used to build a [word index](#word-index). Defined once in `@lesefluss/core` and shared by every consumer (reader, sync, highlights, sessions, conversion helpers). Current rule: split on `/(\s+)/` over UTF-8 plain text; preserve hyphenated and dash-joined sequences as single words; mark a word `breakBefore` when preceded by two or more newlines. Soft hyphens, em-dashes, and en-dashes do not split words. The rule is what makes two word positions over the same content portable.

The rule is versioned: each book stores the `tokenizerVersion` its positions are counted by, and it changes only with the content. Version 1 is the rule above: it folds text to an ASCII/Latin-1 approximation (Łódź reads "Lód", © reads "(c)") and drops what it cannot fold, so Cyrillic, Greek, CJK and most symbols fall out of the word stream. Version 2 keeps every script (each CJK ideograph and each kana its own word, never hyphen-joined, with a voicing or long-vowel mark kept on the kana before it; a space-separated Thai run one word), symbol-only tokens (every Unicode symbol, `\p{S}` as of Unicode 16) and the original spelling, and attaches an opening bracket or quote to the word after it. Version 2 was amended twice in place, before any book or released client used it (LESE-221: a lone backtick and the other symbols it dropped; LESE-222.7: a lone surrogate counts as U+FFFD, the character storage turns it into); from its first use on it is frozen like version 1, and a change needs a version 3. New imports through the book-format importer use version 2 (the app's file and URL imports, and articles saved through the server once its `ARTICLE_BOOK_FORMAT` switch is on, off by default until 3.0 clients are out); pasted text, which the legacy importer takes, and web serial chapters stay on version 1, and an existing book moves to version 2 only through Upgrade book. A sync client lists what it reads in `X-Sync-Capabilities` (`tokenizer:v2`); the server withholds a book from a client that cannot read its version, with everything tied to it, and a client that sends no header (every release up to 2.2) reads version 1 only.

### Highlight anchor

The position pair identifying a highlight in a book. Shape: `{ startWord, startCharInWord, endWord, endCharInWord }` — Option A. Word position pins the token; char-in-word preserves sub-word selection (rare, but cheap to keep). See ADR-0002.

### Session

A continuous reading session: start, end, words read, target book. Lives in the local database. Syncs to the server.

*Real sitting*: a session of at least one minute (`REAL_SITTING_MS`) with at least 5 words read. A shorter *burst* is not written; it waits in memory as a *carry*, and the next burst on the same book joins it if it starts within a sitting's longest pause (10 minutes) on the same day, in any mode: closing and reopening, switching modes and Quick RSVP windows add up to one sitting, saved once it reaches the minute. A sitting joined across modes is recorded as the mode it spent the most active time in; an RSVP-majority row keeps the RSVP dial. Carries are lost when the app restarts and dropped on sign-out, account change and a stats wipe.

*Sitting in pages*: a page book's sitting, or a text PDF's read as Pages, counts pages and time, not words: `mode` `page`, `wordsRead` 0 and `wpmAvg` null (`isReadInPages`). It is real after the minute alone and never feeds a speed.

*Words read* (`reading_sessions.wordsRead`) is the total length of the [read spans](#read-span), not the distance between start and end position.

*Furthest word* (`reading_sessions.furthestWord`) is the end of the highest read span: how far reading got in the sitting, where the end position is wherever a jump or moving back left it. Null on rows recorded before it existed. A sitting never spans local midnight: reading straight through midnight closes it and goes on in a new one from the same spot; a sitting paused, idle or suspended over midnight closes at its last activity and the next activity opens a new one. Each day keeps its own reading, at the cost of one more session for a sitting that crosses midnight. Discarding a sitting whose row was already written (undoing an auto-committed browse) deletes that row locally and on the server. A deleted session is tombstoned on the server and dropped by every other device on its next pull; the tombstone keeps nothing of the reading but the id, whether one session was deleted or all of them by Delete reading stats; a sitting still open on a device when its row is deleted goes on under a new id.

*Mode* is `rsvp`, `scroll`, `page` or `listen`. A `listen` sitting is [read aloud](#read-aloud) time, recorded from the voice's own playback log rather than by the reading tracker, so screen-off listening counts. It counts toward time, streaks, goals and totals, never toward a speed: average WPM, the WPM trend, records, time left and goal pace all skip it (`isMeasurableSitting` in `@lesefluss/core`). Its `wpmAvg` is null.

### Read aloud

Shown to users as **Listen**.

The phone's own speech engine reading the book out loud, from the current [position](#position) on (Android only, free and offline once a voice is downloaded). The original text is spoken, sentence by sentence, not the word index's folded tokens. While it is on, the voice owns the position: the reader saves the spoken word, follows it on screen, and a [listen session](#session) records the time. Scrolling or turning a page stops following without stopping the voice ("Back to voice" / "Listen from here"); tapping a word or jumping moves the voice there. After an interruption (a call, a navigation prompt, a Bluetooth disconnect) it resumes a few words back. In RSVP the voice paces the words. Leaving the reader stops it. Speed is set in words per minute, like everything else; the app learns each voice's pace to hit it. Voice, speed, pitch and rewind are device-local settings.

### Ambience

Shown to users as **Ambient sound**.

Background sounds under an open book: looping sounds and piano pieces. It plays while a book is open in the foreground, or, from a tap, while its settings page is, and keeps silent under [read aloud](#read-aloud), playing or paused, under a session pause and at master volume 0. On Android, unplugged headphones or a lost Bluetooth output stop it as Stop does. Started or stopped stays on the device, and so does whether a mix left on starts by itself with a book (it fades in then) or waits for a tap; what plays is the *mix*, which syncs with the settings. A mix that arrives from another device while one plays waits for the next book or Start.

- **Mix**: the layers that play, each with its own volume, and the master volume over all of them. There is one current mix. Adding a sound or picking a mix while ambience is stopped starts it (piano that joins by its download starts only an empty mix, and only on the page it was asked for); an empty mix cannot be started.
- **Layer**: one sound in a mix: a recorded loop, a generated noise or the piano. The UI says "sound". A layer id this version does not know is kept in the mix and plays nothing.
- **Master volume**: shown as "Volume".
- **Starter mix**: a mix the app ships with. Picking one replaces the other layers and keeps the piano and the master volume; it shows as selected only while the mix holds exactly its sounds, at any master volume.
- **Piano**: one layer that plays short classical pieces one after another. The pieces are downloaded on demand and kept on the device, and Piano joins the mix with the first one; a mix with Piano stays as it is on a device without them, and the other sounds play.
- **Withdrawn piece**: a piano piece the catalog no longer offers; the app deletes it from the device the next time it asks.
- **Saved mix**: a mix the reader named and kept. Picking one restores it exactly, with or without the piano and with its master volume; it can be updated with the current sounds. Each is its own synced row, so mixes saved on two devices both stay.

### Browse mode

A reader state for looking around without moving the [position](#position). It starts on a jump that only previews (contents, search, a link, the scrub bar) or on a manual scroll too fast to be reading. The *anchor* is the position at entry. While browsing, nothing is persisted (no DB, sync or device write) and the [session](#session) is paused; in Scroll a row under the header shows it, in Page view the header's title and a row on the bottom bar. Back returns to the anchor; "Read here" makes the current spot the position and, if it moved, starts a new session. A device position update moves the anchor, not the view. Reading on at the browsed spot (three forward reading-paced settles over a minute) saves it and ends browse. Leaving the book while browsing asks first: Save this place, Keep N% (the anchor), or Stay in the book; a background or kill asks nothing and keeps the anchor. RSVP never browses: its saves always land, and switching to it reads from the browsed spot. The full rules are §17 of `docs/reader-position-design/part-3.md` (I12, I17).

### Read span

A range of the book travelled forward at reading pace within one [session](#session). Movement above the mode's per-tick threshold is a jump (TOC navigation, a progress-bar scrub) and crosses its range without reading it; moving backwards reads nothing, though the range is credited if it is later travelled forward again.

Spans are merged, so a passage re-read in the same sitting counts once, while a gap skipped earlier and read later does count. They are a tracker-internal accounting device: never persisted, never synced. Only their total length is stored.

### Speed model

How fast this reader reads, from one function (`computeSpeedModel` in `@lesefluss/core`) that the app and the server both run on [session](#session) rows, so every surface shows the same number. Only measurable sittings count (`isMeasurableSitting`: no listening, no position jumps), and no *skimmed* ones: a scroll or page sitting above 600 wpm or 1.6x the reader's median sitting, or an RSVP sitting above 1.6x the RSVP median (`speedSittings`). A skimmed sitting's time and words still count toward totals, streaks and goals.

- **Reading speed**: words over active time in scroll and page together; the split per mode is kept for the reader.
- **RSVP speed**: words over active time in RSVP, which is what the engine delivered, shown next to the *dial* (the RSVP wpm setting, stored as `wpmAvg` on RSVP rows). Delivered runs under the dial because of punctuation pauses and the ramp.
- **Reading pace**: words over active time across both, so it follows the reader's mix of modes. It feeds every time estimate (book, goal, Explore) and is never shown as "your speed". Not the [reading goal](#reading-goal)'s **Pace** mode. In the reader, estimates use the current mode's speed instead.
- **Window**: which sittings count. *Recent* (the default) is the newest sittings up to 10 hours of reading; *30 days* and *all time* are the others.
- **Book speed**: a book's own words over active time, across all of its history. Its estimates use it once the book has 30 minutes of reading, the reading pace before that.
- **Fallback**: under 10 minutes of reading in the window, the speed comes from all measured sittings; under 10 minutes in those too, it is not measured yet: the latest speed test, else 225 wpm.

Estimates render as plain values ("4h 10m", no "~"); that a value is estimated is said only in a popover or details.

### Speed test

A one-minute measurement in two rounds, offered in onboarding and from the Speed tab: the reader reads a short passage normally (reading wpm, from words over the time between tap-to-begin and Done), then sees the passage's next part in RSVP at a suggested dial (RSVP wpm, from the delays the engine would use for the words shown, not the wall clock). A reading result outside 120 to 900 wpm is offered for a retry. Each result is a row in `speed_tests`, synced with the stats setting like [sessions](#session) and wiped with them, its values cleared on the server too; the latest one is the [speed model](#speed-model)'s fallback before 10 minutes of measured reading, and every one shows as a marker on the speed trend. Applying the result sets the RSVP dial; nothing else changes the dial.

### Bookmark

A named [word position](#word-position) in one book (a page position, read as Page N of M, in a [page book](#page-book)) (`bookmarks`, label optional). It syncs with sync on, not behind the highlights or stats toggles. A delete is sticky: the server keeps the tombstone (until an admin purges tombstones, once every device has pulled) and no later push revives it, a server tombstone removes the local row whatever its stamp, and a local delete beats a live server row until it is pushed. Deleting a book or a serial takes its bookmarks along, on the server too for clients that send none. Delete reading stats keeps them.

### Drawing

One shape drawn on one page of a [page book](#page-book) or PDF: a pen or marker stroke, a rectangle, circle or arrow, or a typed note, in unrotated page units 0..10000, kept beside the file, which never changes. The UI calls a drawn one a "drawing" and a typed one a "note" (the Note tool, "2 drawings, 1 note", Delete drawing, Delete note), and "drawings" for all of them together (the Drawings tab, Hide drawings); a note on selected PDF text is a highlight's note and belongs to the highlight. Code and storage keep the older name `page_marks` / `PageMark` / `marks`, and the tools `highlighter` (Marker in the UI) and `ellipse` (Circle). The colours are black, red, blue, green, yellow and pink, blue until the reader picks one; a colour this version does not know (from a later release) is kept as it is and shown grey. On a page shown dark, black is drawn light and the Marker lightens the paper instead of darkening it. With a drawing picked in Select, a colour or width changes that drawing. Turning pages from the drawing tools or the keyboard is the reader's own turn and saves the [position](#position); strokes, taps and swipes while drawing never do. Undo and redo reach drawings on every page drawn on since drawing began; one that changes a page not in view names that page and never turns to it. The Marker draws freehand; a highlight ([anchor](#highlight-anchor)) marks a PDF's text and is a different thing. Hiding drawings is a page option, so it applies on all the reader's devices. _Avoid_: page mark, mark, annotation, text box (in UI copy). Deleting a page in the Drawings tab deletes each drawing and note on it; as a delete is final, Undo, there and in the drawing tools, brings them back as new rows with new ids. One row per drawing. It syncs with sync on to clients with both `page-marks:v1` and `page-books:v1`, through its own delta route (`/api/sync/page-marks`): a device pushes only marks changed since the server took them (`pushed_at`) and pulls only what changed since its last pull. The later change to a mark wins, a delete is final on the server and on every device, and a mark past the per-page, per-book or size limits is dropped. A backup carries the live marks in `data/pageMarks.json`; a backup without it restores without marks.

### Finished

A book is finished when it holds a finish time (`finished_at`), never by where its [position](#position) is. Reading to the real end sets it once: in scroll the last words on screen, in page layout (a text PDF's Pages too) the last page shown, in a [page book](#page-book)'s Scroll the last page settled (turning to a page book's last page in Page view finishes nothing: the page after it offers Mark as finished), in RSVP or read aloud the last word; a fling or a jump to the end does not. **Mark as finished** sets it from Book details, the status picker or the page after the end; **Mark as not finished** clears it, and nothing else does (moving back or reading again keeps it). The finish carries its own revision (`finished_updated_at`), so a newer mark or unmark wins across devices. `isFinished` in core is the one rule. A client from before the stored finish still gets the old 95 % rule on the server (`isLegacyFinishedPosition`), dated now and clamped to [added, now].

### Reading goal

A reader's plan to finish one book, stored in `reading_goals` and synced last-write-wins on the raw client stamp: goals are plans, not stats, so they sync with stats sync off too, while [sessions](#session) stay on the device. At most one goal per book is *active*; the others are *completed* (the book was [finished](#finished), or the reader said so; a goal cannot start on a finished book) or *abandoned* (replaced by a new goal, or given up). Removing a goal tombstones it. Not available for serial chapters. Progress is measured by [position](#position), not by time read, so skipping ahead counts. All dates are local calendar days. The arithmetic lives in `services/stats/reading-goal.ts`.

Every goal is in one of two **modes**:

- **Deadline**: the target date is fixed. Each day's target is the remaining part of the book divided by the days left, so a missed day raises the days after it.
- **Pace**: the daily percent is fixed. A missed day moves the projected finish date instead.
  - **Minute goal**: a pace goal whose daily amount is minutes (`dailyMinutes`), the one exception to measuring progress by position: a day is met by the active reading time of that day's [sessions](#session) on the book, every mode and listening included (or by finishing the book that day). The projected finish is the words left over the minutes at the [book's reading pace](#speed-model). `dailyPercent` still holds what the minutes read at that pace, so older clients and the server see a valid pace goal; it drifts as the pace changes and is refreshed on a replan. With stats sync off, sessions stay on each device, so each device counts only its own minutes. A switch to deadline drops the minutes.

The mode can be switched at any time. A switch, or a new target date or daily percent, is a *replan*: the plan line restarts from today's start-of-day position, days already met carry over, and today's reading still counts for today. Deadline to pace keeps today's daily target as the pace; pace to deadline keeps the projected finish as the target date.

- **Start-of-day position**: the position at local midnight, taken from the last [session](#session) that ended before it (a session running across midnight gives its start position), else the goal's start. Reading on a [reader device](#reader-device) creates no sessions, only moves the position on BLE sync, so it counts toward the day it is first followed by an in-app session, or toward today while none has followed.
- **Daily target**: what today asks for, in percent of the book (shown to one decimal) and in minutes at the [book's reading pace](#speed-model). Fixed for the whole local day because it depends only on the start-of-day position. Reading past it is credited. Today's progress counts from the furthest point of the day: the furthest word today's [sessions](#session) read to (the open sitting's included in the reader) or the saved position, whichever is further. Once met the target stays met for the day even if the position moves back (a jump back, or e-ink snapping to a page start). A jump ahead and back does not count; a jump the reader stays at does, as does reading on a paired device today. Past days count the same way, with where the day ended as its position; that end comes from sessions, so a past day read only on a paired device, which records none, does not count. Ahead/behind still uses the current position.
- **Plan line**: the straight line from the plan's start to 100% on the target date (deadline) or at the daily percent per day (pace).
- **On track**: not behind the plan line. *Ahead/behind* is how far the position is past the line at the end of today, or short of it at the end of yesterday, in percent and in days of the line's slope. A reader who has not read yet today but met every earlier day is exactly on track.
- **Reminder**: an optional daily notification at a time stored on the goal (so it syncs), scheduled on the device as a local notification a few days ahead and rebuilt whenever the plan or the day changes. No reminder fires on a day whose target is met. Not available in the web build.
- **Days target met** / **days read**: two counters per goal, separate from the global streak. A day is read when it has a session for the book.

---

## Social

### Handle

A user's unique, human-readable social identity, shown as `@handle`. 3 to 20 characters from
`[a-z0-9_]`, stored lowercase, unique case-insensitively (the `social_handle` primary key). A user
without a handle is invisible to every other user and cannot use social features. Handles are not
searchable and appear in no URL; people connect only through invite links and in-app requests,
including one sent to an exact handle the sender already knows.
Changeable once every 30 days. A released handle (change, account deletion, admin reset) is held for
90 days, during which only the previous owner may reclaim it, and not even they after an admin reset.

### Identity card

The always-visible part of a profile: handle, display name (`user.name`) and avatar. Shown wherever
another user legitimately encounters you (friend requests and lists, invite pages, buddy-read
participants, shares). Not affected by [profile visibility](#profile-visibility).

### Profile visibility

A user's server-side setting for everything beyond the [identity card](#identity-card): `private`
(default: bio and profile sections visible only to the owner) or `friends` (accepted friends see the
bio and the sections whose per-section toggle is on: currently reading, finished books, reading
stats, shared highlights, [milestones](#milestone)). There is no public level. A section is shown only if both the visibility
and its toggle allow it; milestones also need the reading stats toggle. Reading stats show friends only the
*selected stats* (any of books finished, words read, reading time, reading speed, current streak; books and words by
default) for *this year* or *all time*, counted on the server in the owner's stored time zone; selecting none is
the reading stats toggle off.

### Friend

Two users who both consented: one sent a friend request and the other accepted it, or one opened
the other's invite link and confirmed. Stored once per unordered pair (`social_friendship`). Every
friend-scoped feature (profiles, sharing, buddy reads) checks this together with the block and ban
gate; there is no follow relationship and no public friend list.

### Friend request

A pending ask from one user to another, sent to a co-participant of a shared active buddy read or
to an exact handle the sender typed (no search, no suggestions; an unknown, blocked or banned handle
reads as "No one with that handle"). Both ways share one rate limit. Expires 30 days after it was sent. Declining is silent: the sender keeps seeing "pending"
until expiry and a repeat request within 90 days of the decline is accepted but never shown to the
addressee. Mutual requests become a friendship without an accept.

### Block

A one-directional, private mark that ends and prevents all interaction with another user: it removes
the friendship and open requests, and makes each side "not found" to the other in every social
endpoint. The blocked user is not told. Unblocking restores nothing. Books already delivered by a
share stay with their recipient.

### Invite link

A user's single personal URL (`/invite/<token>`) that anyone can open to become their friend.
Multi-use, expires after 14 days, revocable, and replaced whenever a new one is created. Opening it
shows only the owner's [identity card](#identity-card); confirming creates an accepted friendship
at once, because the owner consented by handing the link out. Besides a request to an exact handle,
it is the only way to reach a user outside a shared buddy read: there is no search and no directory.

### Inbox

The signed-in user's list of social events that concern them, stored server-side as
notifications (`social_notification`): what happened, who did it, when, and a single `read_at`.
Only events the other side would expect the user to learn about exist as types; declines,
removed friendships and blocks never produce an item. Actionable items (a friend request, later a
share or buddy-read invite) resolve their state live from the underlying row, so one resolved
elsewhere shows as resolved. A request the user accepted or declined stays as a read item; one
that was cancelled, expired or whose friendship ended disappears. The unread count drives the
Social tab badge. Retention: read items 90 days after reading, all items 365 days after creation.

### Hide from profile

A per-book flag (`books.hide_from_profile`, `sync_books.hide_from_profile`) the owner sets in the
book edit sheet. A hidden book appears in no profile section for any viewer and its sessions are
left out of the profile stats. Private: it rides the metadata revision across the owner's devices
but travels to nobody else, and a shared copy starts visible. Merged on its own rule, so a client
that predates the flag can never clear it.

### Share

An offer of one synced, standalone book from its owner to one accepted friend (`social_share`).
Pending for 30 days, then expired; the sender can revoke it, the recipient accept or decline, and
a decline is never shown to the sender. Accepting copies the sender's row server-side into the
recipient's library with a fresh book id ([content origin](#content-origin) inherited), or links
to a copy the recipient already holds. The copy is then the recipient's: only a
[takedown](#takedown) removes it, and it follows the origin's later
[revisions](#content-revision). At most one open offer per sender, recipient and origin; 20
shares per sender per day; the first share records a one-time rights confirmation. Refused for
non-friends, suspended senders, local-only, unsynced, deleted or series books and taken-down
origins. An accept from an app that cannot read the book's revision is refused with an update
hint, and nothing is copied.

### Collection share

A collection sent to one accepted friend as a list (`social_collection_share`), an unordered one
in the order it shows; the friend's copy is always ordered. It carries its name
and, per place, title, number, order and a digest of the file keyed for this one share. No files
or pictures; storage links (connection and path) only when the sender includes them; never keys.
A place without the friend's book offers **Add from** the [shared connection](#shared-connection)
the sender gave her, else "Needs access" ("Not connected here" when that connection is not set
up on this device, "File not found" when the path is not one it can read). The app calls it a **shared list**; it is not a
**reading list** (a `.cbl` import). Accepting writes the friend's own ordered collection
on their device: places whose file they own link to that book, the rest stay without a book.
Sharing again sends an update the friend applies; a decline is never shown to the sender. The
copy is the friend's: stopping the share leaves it, only a [takedown](#takedown) removes it.

### Share card

An image of a sitting, a finished book or the Speed tab's year (cover, title, terse stats, the
owner's @handle unless toggled off), in Story or Square format, handed to the device's share sheet
or downloaded on the web. Not a [Share](#share): nothing is offered to a friend.

### Card period

The window a stats share card counts: *this month*, *this year* or *all time*, from local midnight on the
first day in the device's own time zone. Card periods are the device's, independent of the profile's
selected-stats period and its stored time zone.

### Milestone

A tier a reader has reached in words read, hours read, books finished, day streak or best RSVP
sitting wpm. Derived from sessions and finished books (`deriveMilestones` in core), never stored,
so the app and the server agree. Shown on the Speed tab, in the session summary and, unless
`show_milestones` or `show_stats` is off, on the profile, where friends see only the reached tiers by day.

### Buddy read

A group of up to 8 people, host included, reading the same [content origin](#content-origin)
together (`buddy_read`, `buddy_read_member`, `buddy_read_invite`). The host invites accepted
friends; pending invites count toward the 8 and void when the read ends or finishes, the inviter no
longer counts, the friendship ends or 30 days pass. A joiner is linked to their own live copy of
the origin, or receives one through the same copy as a share. A current member is active with a
live linked book: a tombstoned, deleted or wiped book counts as having left. Members see each
other's percent, chapter, words ahead or behind (hidden as approximate when word counts differ)
and last active time, with no friendship needed, unless a block or ban hides one from the other.
Co-members may send each other friend requests. The host is the stored host while they count,
else the earliest-joined member; the read is deleted with its last member. A member finishes the
first time their book is [finished](#finished) after joining; one who joined with the book already finished re-reads it, and finishes on reading back to its end (the old position rule), never having to mark it not finished. The read finishes when every member has, and then stays listed read-only. A [page book](#page-book) is read together in a copy that reads the owner's synced file, in a **storage copy** that streams from the owner's storage place, or with the same file of one's own (same `source_sha256`). A storage copy never stores a place: each pull sends the owner's current one, and the owner's connection label while the member reads with them, never its address. It needs the `storage-copies` sync capability; an app without it is asked to update.

The host may set a **deadline** (`buddy_read.target_date`), which every member sees. A member can adopt it as their own [reading goal](#reading-goal) (deadline mode) on their copy; adopting is a one-tap copy, never automatic, and a later change of the deadline leaves adopted goals as they are. The goal belongs to the member's book, so leaving the read keeps it. A deadline that has passed can no longer be adopted. The deadline shows in one place, the read's Deadline section, with the group pace beside it until the member adopts it; from then on their own goal says how they are doing.

### Buddy-read comment

A comment in a [buddy read](#buddy-read), anchored to a passage (word range) or to a chapter's
start (`buddy_read_comment`). Replies are one level deep and take over their parent's anchor. A
member sees a comment only once their **furthest position** (the highest position ever synced or
read in a session, never lowered) has passed the end of the passage or reached the chapter;
their own items and a per-read "show everything" override skip that gate. A read is pinned to the
host's [content revision](#content-revision) at creation (`buddy_read.content_rev`): comment
anchors and furthest positions are stored in that revision, and members on another one see them
translated onto their own. Deleting a comment that
has replies leaves a removed placeholder. Comments of members who left stay; a comment's author
may still delete it. On a [page book](#page-book) a comment is pinned to a spot on a page
(x and y as fractions of the page, never a crop of it) and unlocks once the member reaches that page.

### Collection read

Two friends reading a [shared list](#collection-share) together (`read_together_at` on the share).
Each place is read in its own [buddy read](#buddy-read), tied to the list; a track shows where each
of the two is and the next place they meet at. It is advisory: it never holds the faster reader back.
It ends when either leaves it, the share ends, the two are no longer friends, or either gets a
[sharing suspension](#sharing-suspension).

### Shared highlight

A reader's own synced highlight made visible to others, always as a reference, never a copy:
edits and deletes of the highlight through sync show up wherever it is shared, and a takedown
removes the share, never the highlight. Two places use it:

- **In a buddy read** (`buddy_read_shared_highlight`): shared one by one or all at once with the
  per-read "share all my highlights" setting, uncapped, always shown with its note, seen only by
  the read's group. Unsharing removes it and its reactions; a takedown bars sharing it again.
- **On the profile** (`social_profile_highlight`): shared one at a time, at most 20 per book and
  300 characters of text, the note only when the reader includes it, optionally marked as a
  spoiler. Friends see it in the profile's highlights section and, with the feed on, as a
  `highlight` [feed event](#feed-event) (only for clients that ask with `?include=highlight`).
  Hidden while its book is hidden from the profile; gone when the highlight or its book is
  deleted, on Clear cloud data and on account deletion. Not for articles imported from the web.

### Activity feed

The Activity section of the Social tab: your own and your friends' [feed events](#feed-event),
newest first, for the last 90 days. A friend's event shows only while you are friends (no block,
no ban), their profile is visible to friends, their feed sharing is on and the section the event
belongs to is on; the book must still be in their library and not hidden from their profile. Items
show the day, never the time.

### Feed event

A row saying a reader **started** or **finished** a book (`social_feed_event`), recorded by the
server when a sync push moves a book from want to reading or to finished. Only one of each per
book. It stores no title or position: book details come from the reader's own library row when the
feed is read. A book the server has never seen and a finish older than 72 hours record nothing, so
restoring or importing a library never floods the feed. Started maps to the "currently reading"
profile section, finished to "finished books".

### Live board

The other members of a [buddy read](#buddy-read) shown on the reader's progress bar at their
position in the book, with whoever has the book open right now marked as **reading now** (or
**listening now** while [reading aloud](#read-aloud), without a speed) and their speed in the current sitting. Positions are the ones members already see; reading now and speed
live only in server memory, and speed is credited on the server with the same rule as reading
sessions, so skipping ahead does not count. A member's standing against their own reading goal on
the book shows in their marker's detail, computed on the server from their synced goal and position
in their own time zone. Only one number leaves the server: days ahead or behind, to one decimal.
Never the goal's mode, target date, daily amount or percent behind, since percent and days together
would give away the daily amount and so the date. No standing shows for a member who has finished
the book or has no known time zone. Goals sync whatever the stats setting, so stats sync off does
not hide a standing; "Delete reading stats" removes the goals. A member can switch off sharing
live activity, which also hides everyone else's, goal standings included.

### Content origin

The `(origin_user_id, origin_book_id)` on every `sync_books` row: the row itself for an upload,
the first uploader's row for every copy made from it (a copy of a copy keeps the first origin).
Server-authoritative, backfilled for existing rows, never set by a push; a `sync_book_copy`
record lets a copy keep its origin when it is pushed back after Clear cloud data. Clients receive
only `originKey`, an HMAC of the pair: equal keys mean the same content, and nothing about who
uploaded it. The same word stream, which is what buddy reading needs (ADR-0002, ADR-0004), also
takes the same [tokenizer version](#tokenization-rule): a copy carries its source's, and equal origin
keys mean equal word positions only at the same [content revision](#content-revision), which also
covers the tokenizer version (ADR-0006, ADR-0007).

### Content revision

`content_rev` on a `sync_books` row, starting at 1. From revision 2 on, text and tokenizer
version are fixed per (content origin, revision); revision 1 stays replaceable, as it always was
for released clients. Only the origin's owner introduces the next revision, pushed with
a revision map (equal runs of words from the previous revision) that the server keeps per origin in
`sync_book_revisions` with a hash of the revision's text and tokenizer version, so every copy
translates old positions through the same map and a push claiming that revision must carry the
same text and version. A revision of a book that has a live copy in another account must keep
at least half of the stored text's words, counted where both texts hold the same word, so a copy
never follows its owner to a different book; one push has three such books checked, and the
rest are refused until a later push sends them again. A revision from revision 1 must also keep that
half of each live copy's own revision-1 text, since revision 1 stays replaceable per account.
A push answers each revision it introduces: `admittedRevisions` lists the ones it recorded, and
`refusedRevisions` the ones it did not, each with a reason (`not-owner`, `revision-taken`,
`invalid-map`, `shared-text`, `check-later`; a client reads an unknown reason as a refusal). A
syncing device takes its own revision in only once the server admitted it; a refused one leaves the
book and its anchors as they were, on the device and on the server, and a book too large to sync is
not revised. A device that does not sync revises the book alone, at its revision number, and keeps
a **local revision** record (from revision and hash, new hash, map). A book the account does not
hold goes up with the new text as its first upload. For one it holds, the first pull after
sign-in settles the record: the account at the record's revision with its text → the revision is
pushed as the next one with the record's map; the account already at the next one with this text →
taken in; withheld, an old server or a text change still underway → held; any other text → the
device aligns to the account's text and drops the record once that is taken in. Until settled, the
book, its anchors and its reading sessions stay out of merges and pushes. A pull marks a copy (`isCopy`), so a device
never offers a revision of a book only its owner can revise. Revision rows go once no live row reads their origin:
with Clear cloud data, account deletion or the tombstone purge of the last row.
A content push from the origin's owner for an origin with no revision rows left, and no copy in
another account, lays down a **baseline**: its text is stored at the revision it claims, with a
row that has no map leading to it, so a device behind it gets the text alone and no map leads
across it.
A push never replaces content with a lower revision. An **identity revision** keeps the text: its
map is one equal run over every word and its text and tokenizer version hash the same as the
previous revision's (a markup-only change); styling a book from its kept original is one. The row's **text revision** (`text_rev`) is the last
revision whose text changed; a book whose text revision is past 1 is withheld from clients that do
not declare `book-revisions`, so a book raised only by identity revisions still reaches them.
When a row moves to a higher revision, the server **remaps** its anchors in the same push:
position, highlights, bookmarks, session start / end / furthest, goal start words and link ranges
follow their words through the maps, without restamping them. Anchors pushed by a client on an older revision
(every client without `book-revisions` holds revision 1) are translated onto the row's revision.
An anchor inside deleted text snaps to the nearest surviving word; a snapped highlight or bookmark
is flagged (`anchor_snapped`). Past a baseline, a claimed revision above the account's own row is
never taken: no client of that account can hold its text, so the book's anchors are left out and reported.
A deleted book's anchors are stored as pushed and never translated: its words are gone, and its
reading sessions keep counting in stats on every client, so they are sent even to clients the book
itself is withheld from.
A device states the revision of each book it holds past 1, and of a book with a local revision
record also at 1, with the start of its text's hash (`X-Sync-Have-Revs`, `id@rev:hash8`; older
builds send `id@rev`, which is trusted; at 1 only a stated hash counts). A hash the
server has not recorded for that revision means another text under the same number: the device
counts as holding none, gets the row's text and no maps. A content-less push that presents the
stored revision's hash keeps that revision for word count, size and chapters. A pull
sends a book whose row is at a later text revision with its text and the maps from the device's
revision, and the device **takes the revision in**: text, word index and every stored anchor move
onto it in one transaction, without restamping. A highlight the maps cut (its anchor **snapped**:
a word of it is gone) is looked up by its text within 2000 words of where it snapped and put there,
restamped so that range wins the next push; where its text is gone it stays where it snapped and the
device marks it moved for the reader. A pull flags the highlights the server's own remap snapped, and
the device looks those up the same way. A text sent without maps (the device is behind a
baseline, or holds another text under the same number) is **aligned** by the device to its own
text, and the anchors move through that alignment the same way. A book a device cannot take in yet
(an open reader holds its text, a transfer to or position sync with the single-book ESP32 is
running, the text is missing, or the two texts are too far apart to align) is **held back**:
nothing of the pull about that book merges, and the next sync tries again. A device that already holds the row's text revision gets
neither text nor maps and keeps its own revision. A copy follows its origin: a pull from a `book-revisions`
client raises each of the account's copies whose owner row is at a later revision, anchors
remapped, unless the origin was taken down, the owner's sharing is suspended, either side blocked
the other or the new text does not fit the account's quota. A copy raised past a text change is then
withheld from the account's devices without `book-revisions`, which keep the copy they hold.
**Upgrade book** is the owner's re-import of a book from its kept original: a revision that changes
the text, its map from aligning the two texts, offered on book detail only to the origin's owner and
only after a confirm that says older apps lose the book.

### Book markup

A book's structure and styling (blocks, marks, and the headings, chapters, image anchors and page
breaks held out of band), stored beside its canonical text and keyed to it by **text offsets**:
UTF-16 code-unit positions, never inside a surrogate pair (`TextOffset`, `packages/core/src/book-format/`).
The text itself carries no markup and no in-band heading lines, except a text the old importer
wrote: its `# ` lines stay in the text, and a heading the markup places right after one hides it. Markup carries its **format
version**; a reader of any version reads an unknown block as a paragraph and ignores an unknown
mark. Markup is fixed per [content revision](#content-revision): it changes only with a newer
revision or a replaced text, so an identity revision is a markup-only change. Sync exchanges it only
with clients that declare `book-format:v1` in `X-Sync-Capabilities`; others get the same books as
before markup existed. Share copies carry it, and the content quota counts it. On a device it lives
in `book_content.markup`, next to the **import report** (`import_report`): what the importer could
not carry over. A web serial chapter's markup is the exception: each device derives it from the
chapter's fetched HTML, placed on the chapter's frozen text, and it is never synced; a refetch
clears it. See ADR-0006.

### Book-format importer

The importer that writes [book markup](#book-markup) and an import report beside the canonical
text, for EPUB, FB2, DOCX, MOBI/AZW3, TXT, Markdown, HTML and PDF files and for articles fetched by URL
(`BookFormatOptions` in `@lesefluss/book-import`). An EPUB section is styled in a sandboxed frame,
so class-only styling survives; a section the styled pass fails on keeps its text as plain
paragraphs. Every file and URL import in the app runs it; only pasted text goes through the legacy
importer, which writes no markup. Its books get tokenizer v2, which a 2.2 client never receives.

### Reader

The app's one reader (`apps/capacitor/src/reader/`): it renders [book markup](#book-markup) and
images, and opens every book. A book without markup (the legacy importer's, or one from before
markup) is read through `legacyMarkup()`, rebuilt from its text. Until LESE-302 a classic reader
stood beside it behind a Labs switch; both are gone.

From a 600 px wide window the reader has **Columns** (Auto, 1, 2, 3) and **Text width** (Narrow,
Medium, Wide, Full) in Aa's Layout view; both are device-local and never sync. Columns apply to the
page layout only: Auto shows as many columns (up to three) as fit at a readable width, a fixed
count drops columns that would get too narrow. Text width caps each column, and the scroll
layout's one column. `readerGeometry` is the one rule; below 600 px a phone keeps one column.
The header and the bottom band span the window. Changing either setting keeps the word on screen
and saves nothing (N1c).

### Notice

A report (DSA Art. 16) that a profile, a shared book or a [shared list](#collection-share) is illegal or breaks the terms, filed in the
app by a signed-in user or on the public `/report` form by anyone. Stored in `social_notice` with a
text snapshot of the target at report time, the notifier (account, or typed name and email), the
reason and explanation, and later the decision. Every notice is decided by an admin: rejected, or
actioned with one restriction. The reported user never learns who notified; the notifier learns the
outcome. Closed notices are deleted 24 months after the decision; notices outlive both accounts.

### Takedown

The removal of a synced book because of a notice: the row is tombstoned like an admin delete and a
`social_takedown` record is written for the `(user, book)`. The sync push drops any book with a
record, so a device that was offline cannot bring it back, even after the tombstone itself was
cleaned up. Scope `copy` removes the reported copy; scope `origin` (book sharing) removes every
copy of a source book and blocks sharing it again. A takedown of a
[collection share](#collection-share) (`take_down_collection`) tombstones every friend's copy of
that sender's collection and bars sharing it again.

### Sharing suspension

A restriction (`social_restriction`, kind `sharing_suspended`) that stops a user from
sharing books, starting buddy reads or sharing highlights, for 7 days, 30 days or until lifted.
Reading, sync and existing friendships continue and friends are never told of it, though a
[collection read](#collection-read) with them ends. Imposed by an admin
on a notice, or automatically when three notices against the user were upheld within 180 days.
Expiry is a timestamp comparison at read time (`isSharingSuspended`); no job lifts anything. Every
restriction comes with a statement of reasons (DSA Art. 17) by email and inbox item.

---

## Storage

### Lesefluss cloud

The account's own storage on the Lesefluss server: synced books, progress and settings, and the
files kept there (Settings → Lesefluss cloud, its **Space** section). The one name for it in every
screen, doc and message. _Avoid_: Cloud sync, Cloud storage, Synced files, cloud account. Its file
list is **Book files** (each with Remove, which keeps the file on the devices that have it) and
**Originals** (below).

### Connection

A user's own S3 bucket or OPDS server set up under Settings → Your storage. Its row (label, kind,
display host) syncs; the address and keys live only in the device's secure store, so another
device shows it as "not connected here" until set up there. Lesefluss reads a connection with GET
and HEAD; an S3 connection whose key may write can also store books (put, multipart upload and
delete of one object, signed for a key under the connection's own bucket and folder). OPDS and
shared connections are never written to.

### Storing test

**Test storing books** in a connection's ⋯ menu, the one name wherever the UI asks for it: the on-demand check whether an S3 connection can store books: it puts `.lesefluss-write-test` in
the connection's folder and deletes it again. The result is one of can store books here, can store
but not remove, or read only, and is kept on this device only; saving or forgetting the connection
resets it to untested.

### Place

Where a book's own file is stored: this device, Lesefluss cloud, or an S3 connection and a path
in it (`sourceConnectorId` + `sourcePath`), shown as **Original file** in Book details (`storedPlaceOf`).
A friend's copy and a text without a file have none. **Move** writes the file to the new place,
checks its fingerprint there, re-points the book and only then frees the old copy, so a failed or
cut-off move leaves the old place as the truth. A move is refused before it starts when a friend
who reads the book's file could not reach the new place.

### Place revision

`placeUpdatedAt` (server `place_updated_at`): the time a book's place last moved. The server takes
a pushed place, a cleared one included, only with a newer revision; a push without one keeps the
stored place. A client sends the revision only to a server that has the `place-moves` capability;
it remembers that across restarts, so a push before the first pull still sends it.

### Pending removal

An old copy a move frees later, kept on this device: the Lesefluss cloud copy always, the device
file only when not kept, a file in a connection only when the user ticked it. It runs only once
the server's push answer lists the book as placed (`placedBookIds`: it kept the pushed place, not
another device's newer one); a server that lists none frees nothing. A file another live book
still reads stays. A
**pending leave** is the same for a move out of a connection into Lesefluss cloud: the place is
cleared once the cloud holds the file.

### Originals

A text book's kept original (EPUB, PDF, Markdown, HTML, FB2, DOCX, MOBI, AZW3) sent to Lesefluss cloud unasked on import.
It is a lower tier inside the content quota (`yields`): it never takes space text, images or a page
book's file need, and is freed first when they need room. Settings → Lesefluss cloud shows its total
with Remove all. _Avoid_: Original files.
Moving it to the cloud on purpose makes it full tier.

### Default place

**New books go to** (Settings → Your storage): where a book imported from a file on this device is
moved after import, on this device only. A refused move leaves the book on this device with the
reason on its row; a removed or read-only connection falls back to this device.

### Connect another device

Handing connections, keys included, from one signed-in device to another of the same account
(Settings → Your storage, LESE-364). One device shows a code (QR or six groups of four), the other
scans or types it; both show the same check word, and nothing is sent until both say it matches.
The server only relays sealed messages and forgets the session after use or 5 minutes; the keys
are end to end encrypted (`packages/core/src/pairing`). In the browser the server also serves the
code that encrypts, so the promise holds fully only in the Android and desktop apps. Not the device
link sign-in (`/link`), which signs a phone in.

The same code and check word also hand connections to a [friend](#friend)'s account: see
[shared connection](#shared-connection).

### Shared connection

A [connection](#connection) one user handed to a friend's account with "Share with someone" (LESE-368).
The sharer picks her own connections and either her own key or a different key she made for the
friend at the provider (best read-only); both see each other's name and handle with the check word.
The receiver's copy is her own row with a new id and a write-once `shared_by*` mark naming the sharer,
shown as "Shared by …"; she cannot share it on. Taking access back means deleting the key at the
provider. Only on servers that announce connector sharing. Not a [share](#share), which offers a book.

### Streamed book

A page book imported from a connection without a copy on the device: the reader fetches the
file's parts by range as pages need them (`services/connectors/streamed-book.ts`), or page by page
from an OPDS catalog that offers page streaming. The book keeps its connection id, its path in
the storage and its fingerprint; on a device without the connection it reads as "not connected
here". A file replaced at the same path is taken on when the book is opened, or when its watched
folder is checked and the storage lists file sizes (`services/connectors/replaced-file.ts`): the book
counts the new file's pages and keeps its [position](#position), clamped to the last page; its
[drawings](#drawing) stay on their page numbers.

### Keep offline

A streamed book's whole file, or a text book's original from a connection, downloaded once and
kept on this device only (`keepBookOffline`). The download must match the book's fingerprint, or its
pages for a book without one. Turning it off drops the device copy; the file in the user's
storage is never touched either way.

### Watched folder

A collection tied to a folder in a connection (`source_connector_id`, `source_path`, `watched`).
Each device with the connection lists the folder and imports what is new; a path or a
fingerprint already in the library is skipped, and a [streamed book](#streamed-book) whose file was
replaced takes the new one on. The pair syncs and is kept in backups, never a
key.

### Chunked column

A large TEXT column in `book_content` (`content`, `wordIndex`) read and written in
bridge-sized pieces rather than one value. Moving a multi-megabyte string across the Capacitor
SQLite bridge in a single statement OOMs the native side (`JSONObject.toString` on the whole
param/result). The chunked-column module (`services/db/long-text.ts`) appends with
`SET col = col || ?` and reads with `substr`/`length`, capped at a fixed character count per
round-trip. See ADR-0003.

### Local-only book

A book whose plain-text `content` exceeds [`MAX_SYNCED_CONTENT_BYTES`](packages/core/src/sync.ts)
(20 MB). It is stored and read on the importing device but excluded from cloud sync: its content
and wordIndex would exceed the bridge and server-body limits, and its wordIndex is not persisted
(rebuilt on open). Eligibility is a pure function of `books.size` via `isSyncEligible(book)`; there
is no separate flag. See ADR-0003.

### Image store

A book's body images, content-addressed: kept once per distinct image under its sha256, however
many books hold it. On a device the bytes are files under `blobs/` (OPFS on web) and `book_blobs`
says which book uses which hash; the older per-book `book_images` table (base64 rows keyed by
archive path) remains only for a web build without OPFS and for books not yet moved. On the server
the bytes live in object storage, `sync_blobs` describes them and `sync_blob_holders` records who
proved holding them by uploading. A synced book reads an image only when its markup places the
hash and its account or its [origin](#content-origin) holds it; a share copy's holder places only
images its origin places. Backups carry the bytes as `blobs/<sha>.<ext>`.

---

## Devices

### Reader device

An external hardware device that can display book text. Two exist today:

- **lesefluss esp32**: our button-only RSVP reader. Single book at a time. Single-book BLE schema.
- **rsvpnano**: third-party touchscreen ESP32-S3 reader. Multiple books on disk. Multi-book BLE schema. Source: `apps/rsvpnano` (submodule, MIT).

The esp32 stays single-book (see ADR-0001).

### Device descriptor

The typed declaration of how to talk to a class of device over BLE. Lives in `services/devices/<kind>/`. Contains: service UUID, per-characteristic UUID + JSON codec + access mode, optional transfer-channel config. The descriptor *is* the protocol surface for that device.

### BLE transport

The generic, descriptor-driven module that turns a descriptor into a typed adapter. Owns chunked transfer, ACK queue, connection lifecycle, JSON encoding. One implementation, two consumers. Lives at `services/ble-transport/`.

### Codec

The encode/decode pair attached to each characteristic in a descriptor. Operates at the JSON layer (typed payload ↔ DataView). Per-characteristic, declared in the descriptor.

### Device capabilities

Derived flags describing what a connected device can do. Derived from the descriptor (presence of a characteristic implies a capability). Surfaced to UI via `useDeviceCapabilities()`. No separate capabilities object exists. The descriptor *is* the capability source.

### DeviceSync

The capacitor-app UI component that dispatches between device-specific sync flows. Reads capabilities, renders `<SingleBookSync>` or `<MultiBookSync>`. Routes mount `<DeviceSync>` and never know which kind of device is connected.

### Book identity mapping

The convention by which a lesefluss book (UUID-keyed) correlates with the same book on a device (hash-keyed). The app uploads books with the filename `{lesefluss-uuid}.rsvp` so the device-side FNV-1a hash of the SD path is reproducible client-side without a lookup.

The single-book ESP32 keeps the library id the book was sent under (`book_hash`) and its title. When a re-import changed the id, the app finds the book by its title (exactly one library book, compared as lowercase ASCII letters and digits) and stores a **single-book link** (device `book_hash` → library id, device-local) so later syncs follow the link directly.

The single-book ESP32 counts positions as byte offsets into the text it was sent and never reports
which revision that was. The app keeps, per paired device, the **device revision** it last sent there
(device-local); while the book moves past it, that row keeps the old revision's word index and the
maps onward. On the next connect the app maps the device's offset through them onto the current
revision, keeps it when it is ahead, and sends the current text again. The row's revision counts
back from the book's by the maps it holds, so another text of the same revision (one aligned map, no
new number) steps the device revision back one; the device's words still map onto the new text.

---

## Packages

### `@lesefluss/ble-config`

Source of truth for BLE protocol constants. Two JSON files, two TS namespaces:

- `config.json` plus the `singleBook` namespace cover the lesefluss esp32 schema.
- `config-multibook.json` plus the `multibook` namespace cover the rsvpnano schema.

Code generators (`generate-py.ts`, `generate-cpp.ts`) read the JSON files to emit firmware-side constants for the esp32 (Python) and rsvpnano (C++) respectively.

### `@lesefluss/book-import`

Source-side parsers that turn external book formats (EPUB, web pages, etc.) into the app's internal book shape. Import-shaped only. Export to device formats lives at the call site, not here.

---

## What this file is not

- Not API docs. Per-module docs live with the module.
- Not a changelog. Decisions go in `docs/adr/`.
- Not exhaustive. Add terms as they earn their place.
