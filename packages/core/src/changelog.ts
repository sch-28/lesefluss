export type ChangelogTag = "App" | "ESP32" | "Website";

/** The lucide icons the app's What's new popup maps these names to. */
export type ChangelogIcon =
	| "library-big"
	| "gauge"
	| "volume-2"
	| "monitor"
	| "bookmark"
	| "check"
	| "type"
	| "archive-restore"
	| "refresh-cw"
	| "hard-drive"
	| "users";

/** Show me target: an app route with its search, or `rsvp` for RSVP in the last book read. */
export type ChangelogLink = `/${string}` | "rsvp";

export type ChangelogEntry = {
	date: string;
	title: string;
	tags: ChangelogTag[];
	changes: string[];
	/** A tile in the What's new popup, as far as the popup has room. */
	highlight?: boolean;
	icon?: ChangelogIcon;
	/** The one line a tile shows instead of the changes. */
	summary?: string;
	link?: ChangelogLink;
};

/** A React key for an entry: one release adds several entries with the same date. */
export const changelogEntryKey = (entry: ChangelogEntry) => `${entry.date} ${entry.title}`;

export const changelog: ChangelogEntry[] = [
	{
		date: "2026-12-08",
		title: "Fixes",
		tags: ["App", "Website"],
		changes: [
			"Sign in with a code from the browser page when the browser can't open the app, on one calmer sign-in screen",
			"Your profile sits at the bottom of the desktop sidebar",
			"Folder imports keep running when you leave the page and say when they stopped",
			"Select all, the count and range select when picking files from your storage",
			"Series can be selected and deleted with the rest of your library",
			"Dialogs close in one piece and keep their height between steps",
			"The Linux AppImage can add itself to your app menu",
		],
	},
	{
		date: "2026-12-07",
		title: "Lesefluss on your computer",
		tags: ["App"],
		highlight: true,
		icon: "monitor",
		summary: "A desktop app for Linux and Windows, synced with your phone.",
		changes: ["Lesefluss runs on Linux and Windows in its own window, synced with your phone"],
	},
	{
		date: "2026-12-07",
		title: "Read from your own storage",
		tags: ["App"],
		highlight: true,
		icon: "hard-drive",
		summary: "Read comics and PDFs straight from your S3 bucket or OPDS server.",
		link: "/tabs/settings/storage",
		changes: [
			"Read comics and PDFs straight from your S3 bucket or OPDS server, and watch its folders for new books",
			"Move your connections to another device with a QR code",
		],
	},
	{
		date: "2026-12-07",
		title: "Collections with their own page",
		tags: ["App"],
		highlight: true,
		icon: "library-big",
		summary: "Every collection has its own page, and the reader offers the next book in it.",
		link: "/tabs/library",
		changes: [
			"Every collection has its own page with progress and Continue, and the reader offers the next book in it",
		],
	},
	{
		date: "2026-12-07",
		title: "Reading together",
		tags: ["App"],
		icon: "users",
		changes: [
			"Buddy reads and page comments work on comics and PDFs",
			"Share a collection or your storage with a friend and read it together",
		],
	},
	{
		date: "2026-12-07",
		title: "Comics and PDFs on your other devices",
		tags: ["App"],
		icon: "refresh-cw",
		changes: [
			"Turn on Sync this file in Book details to open a comic or PDF on your other devices",
		],
	},
	{
		date: "2026-12-07",
		title: "Fixes",
		tags: ["App"],
		icon: "check",
		changes: [
			"Goals count everything you read, also past your target",
			"Smoother scroll flings, plain web addresses as links, line breaks kept in newly imported TXT books and true fullscreen on Android",
			"Your reading position is saved more safely: when the app is closed or swiped away, at the end of an RSVP run, and when two devices read the same book",
			"The web app runs under a stricter security policy",
		],
	},
	{
		date: "2026-12-07",
		title: "Books in clean typography",
		tags: ["App"],
		highlight: true,
		icon: "type",
		summary:
			"Every book shows in Lesefluss's own clean typography, in the font and spacing you pick.",
		link: "/tabs/settings/reader",
		changes: [
			"Every book shows in Lesefluss's own clean typography, set in the font, size and spacing you pick, the way an e-reader reflows a book. A book that looks different from its original file is not broken",
		],
	},
	{
		date: "2026-12-07",
		title: "Backup and restore",
		tags: ["App"],
		highlight: true,
		icon: "archive-restore",
		summary: "Your whole library in one zip file, and back again on any device.",
		link: "/tabs/settings/export",
		changes: [
			"Export a full backup: every book, highlight, note, bookmark, reading position, stat and setting in one zip file",
			"Restore it on any device. A restore adds to your library and never wipes it, and anything newer on the device is kept",
		],
	},
	{
		date: "2026-12-07",
		title: "Books that get updates",
		tags: ["App", "ESP32"],
		highlight: true,
		icon: "refresh-cw",
		summary: "When a book's text is updated, your place and highlights stay on the same words.",
		changes: [
			"A book in your library can get an updated text from the cloud. Your place and highlights stay on the same words, on every device and on the ESP32",
		],
	},
	{
		date: "2026-12-07",
		title: "The new reader",
		tags: ["App"],
		icon: "type",
		changes: [
			"Every book opens in the new reader. It keeps a book's headings, italics, footnotes, links and images: a footnote opens in a popup, a link takes you to its place in the book, and a tap on an image zooms it",
			"EPUB, Markdown and HTML files import with their headings, italics and images",
			"Search hits are marked in the text. After a jump, a strip under the header takes you back to your place or keeps the new one",
			"Page view for PDFs, comics (CBZ, and CBR on Android) and fixed-layout EPUBs: zoom, double pages, vertical scroll for webtoons and right to left for manga",
			"Copy from the selection bar, keep the screen on, a theme that follows your system, orientation lock, go to a percent, fullscreen and a brightness control",
			"On Android, open a book file with Lesefluss from your file manager, or share it to Lesefluss from any app",
			"Read aloud has its own controls with the sleep timer, RSVP keeps its sound, and in a buddy read, marks on the progress bar open the comments at their place",
			"Update Lesefluss on every device you read on, so your books and your place keep syncing between them",
		],
	},
	{
		date: "2026-12-07",
		title: "PDFs as pages",
		tags: ["App"],
		icon: "library-big",
		changes: [
			"A scanned PDF without text imports as its own pages, to read page by page",
			"A PDF can switch between its text and its original pages under Show in Aa, on the same place in the book",
			"The PDF stays on your device. On another device, add the same file and it opens at the page you reached",
			"A backup also carries your page books' files, so a restore opens them right away",
		],
	},
	{
		date: "2026-11-15",
		title: "Organize your library",
		tags: ["App"],
		highlight: true,
		icon: "library-big",
		summary: "Collections, smart shelves and series, with one bar to filter, search and sort.",
		link: "/tabs/library",
		changes: [
			"Put books into your own collections, or make smart shelves that fill themselves from rules you set",
			"Books from the same series are grouped, each series with its own page in reading order",
			"Filter, search and sort from one bar. On a computer you can also switch to a table and edit books right there",
		],
	},
	{
		date: "2026-11-15",
		title: "Your reading speed",
		tags: ["App"],
		highlight: true,
		icon: "gauge",
		summary: "A Speed tab in Stats, and how long each book will take you.",
		link: "/tabs/stats?tab=speed",
		changes: [
			"Stats has a new Speed tab with your speed over time and a short speed test",
			"Books show how long they'll take you, and a goal can be a number of minutes a day",
		],
	},
	{
		date: "2026-11-15",
		title: "RSVP with sound",
		tags: ["App"],
		highlight: true,
		icon: "volume-2",
		summary: "Turn on audio and the words are read aloud, right in RSVP.",
		link: "rsvp",
		changes: [
			"RSVP has an audio switch. Turn it on and the words are read aloud, without leaving the RSVP view",
		],
	},
	{
		date: "2026-11-15",
		title: "Reading on a computer",
		tags: ["App"],
		icon: "monitor",
		changes: [
			"Press Ctrl+K (Cmd+K on a Mac) to find any action, and ? to see every keyboard shortcut",
			"Quick RSVP opens a small window that reads along with the book you have open",
			"Install the web app from your browser and use it like any other app, also offline",
		],
	},
	{
		date: "2026-11-15",
		title: "Bookmarks, Wishlist and export",
		tags: ["App"],
		icon: "bookmark",
		changes: [
			"Bookmark any spot in a book. Bookmarks sync to your other devices",
			"Save books and web novels from Explore to your Wishlist and import them when you're ready",
			"Export a book's highlights and notes as a Markdown file for Obsidian",
		],
	},
	{
		date: "2026-11-15",
		title: "Fixes",
		tags: ["App"],
		icon: "check",
		changes: [
			"Streaks and stats no longer count sittings shorter than a minute",
			"Books imported before version 1.4.0 show progress and time left again",
			"A phone with its clock set ahead no longer overwrites newer progress from your other devices",
			"Diagnostics are off unless you turn them on",
		],
	},
	{
		date: "2026-10-29",
		title: "Accessibility and reader options",
		tags: ["App"],
		changes: [
			"New reader fonts: Atkinson Hyperlegible, OpenDyslexic and Literata, plus bold text and adjustable letter, word and paragraph spacing",
			"Justified text with hyphenation, in scroll and page mode",
			"New high contrast reader theme",
			"Reading ruler: highlights the lines you're reading and dims the rest",
			"The reader works with TalkBack and other screen readers",
			"The app follows your system font size and reduce motion setting",
			"Page mode shows two pages side by side on wide screens like tablets",
			"The reader's More menu is bigger and easier to tap",
			"See how much cloud storage you use under Settings > Cloud Sync, and which books aren't backed up when it's full",
			"Deleted reading sessions now disappear on all your devices, and reading goals sync even with stats sync off",
			"Read-aloud fixes: page turns no longer jump back while listening, and swiping the app away stops the voice",
		],
	},
	{
		date: "2026-10-21",
		title: "Listen to your books",
		tags: ["App"],
		changes: [
			"Tap the headphones in the reader to listen to your book on Android, also with the screen off. Works offline with your phone's voices",
			"The spoken word is highlighted and the page follows along. Tap a word to continue from there",
			"Control it from the lock screen, headphones or your car. Set speed in wpm, pick a voice and use the sleep timer, also in RSVP",
			"Listening counts toward your goals and streaks, but not your reading speed",
		],
	},
	{
		date: "2026-10-20",
		title: "Turn pages with volume buttons",
		tags: ["App"],
		changes: [
			"New setting to turn pages with your phone's volume buttons in page mode, and change speed with them in RSVP",
			"Find it in the reader's Appearance menu or under Settings > Reader. It's on by default in E-ink mode",
		],
	},
	{
		date: "2026-10-19",
		title: "Reading goals",
		tags: ["App"],
		changes: [
			"Set a goal for a book: finish by a date or read a fixed amount each day",
			"See your daily target, whether you're ahead or behind, and a chart of your progress",
			"A ring in the reader shows today's progress, and a line in the text turns green when you reach your target",
			"Optional daily reminder, skipped on days you've already hit your target",
			"Buddy reads can have a shared deadline you can adopt as your own goal",
			"Search and Appearance moved into the reader's More menu, Browse mode into the bookmarks sheet",
		],
	},
	{
		date: "2026-10-04",
		title: "E-Reader support",
		tags: ["App", "Website"],
		changes: [
			"Sign in without a browser: the app shows a code and a QR code, and you confirm it from your phone or any signed-in browser at lesefluss.app/link",
			"You can also sign in with email and password right in the app",
			"New E-ink display setting under Settings > General: no animations, no blur, black on white, and instant page turns. On e-readers the app turns it on for you or offers it",
			"Books open noticeably faster in page mode, and page turns are quicker on slower devices",
			"Page turns pressed in quick succession, for example with an e-reader's page buttons, no longer get lost",
			"If Android runs low on memory and closes the reading view, the app restarts instead of crashing",
			"Devices with an outdated Android System WebView now get a short explanation and an update link instead of a blank screen",
			"PDF import works on older Android WebView versions",
		],
	},
	{
		date: "2026-10-03",
		title: "Social tab and settings redesign",
		tags: ["App"],
		changes: [
			"The Social tab got a new look. Your friends now show up with the book they're reading and how far they are",
			"Settings pages all share one consistent style",
			"Appearance is split into Reader, with a live preview of your text settings, and General for theme, app text size, and startup options",
		],
	},
	{
		date: "2026-10-02",
		title: "Images in books and a new Explore",
		tags: ["App"],
		changes: [
			"EPUB images now show up in the reader, in both scroll and page mode",
			"Books you imported before get their images the next time you open them, without touching your progress",
			"Importing an EPUB that's already in your library from another device now attaches to that book instead of creating a duplicate, and brings its images along",
			"Browse mode: jumping around with the contents, search, or highlights no longer moves your saved position. Tap Back to return, or Read from here to continue where you are",
			"Explore has one search for both the catalog and web novels, plus tags, filters, sorting, and a list view",
			"Book pages in Explore show length, reading time at your speed, more books by the author, and a share button",
			"Explore now has shelves based on what you and your friends read",
			"Books already in your library are marked in Explore, and you can add others with one tap",
			"New Project Gutenberg books show up in the catalog again",
			"The contents list opens at your current chapter",
			"Streaks are more forgiving: any session counts, reading before 4am counts for the day before, and every 7 days read earns a freeze (up to 2) that covers a missed day",
			"The progress line at the bottom of the reader is dimmer so it doesn't pull focus from the text",
		],
	},
	{
		date: "2026-09-28",
		title: "Friends and buddy reads",
		tags: ["App", "Website"],
		changes: [
			"New Social tab. Pick a handle and add friends with an invite link",
			"Friend profiles show what your friends are reading. You choose what's visible and can hide single books",
			"An activity feed shows when friends start or finish a book",
			"An inbox for friend requests, shared books, and buddy read invites",
			"Send a book to a friend and they get an exact copy in their library",
			"Buddy reads: read a book together with friends and see everyone's progress live while you read, including who is reading right now and how fast",
			"Comment on a spot in a buddy read book. Comments stay hidden until you've read that far, so nobody gets spoiled",
			"React to each other's highlights in a buddy read",
			"Profiles and shared books can be reported from the app, or by anyone through a form on the website",
			"New highlight toolbar with bigger, labelled buttons, long press and drag to select, and the same toolbar for creating and editing",
			"Fixed scroll mode sometimes resetting your saved position after a small scroll, for example when the keyboard opened",
			"Fixed the web app losing its local library after signing in",
		],
	},
	{
		date: "2026-08-28",
		title: "Word lookup rebuilt",
		tags: ["App"],
		changes: [
			"Word lookup works again - the dictionary service it used had gone offline",
			'German books now get German definitions, and looking up a word like "Sprüche" shows you that it is the plural of "Spruch" along with what Spruch means',
			'Words with umlauts and accents can finally be looked up - "Bäume" and "café" used to be silently mangled before the lookup happened, which also affected the glossary and in-book search',
		],
	},
	{
		date: "2026-08-27",
		title: "App shell overflow",
		tags: ["App"],
		changes: ["Fixed missing safety inset on some devices"],
	},
	{
		date: "2026-08-20",
		title: "Page mode fixes",
		tags: ["App"],
		changes: [
			"The progress bar in page mode can be hidden again: tap the middle of the page to show or hide it, and turning a page hides it",
			"Rotating your phone or changing the font size or line spacing no longer jumps you to a different page",
		],
	},
	{
		date: "2026-08-14",
		title: "Book management",
		tags: ["App", "Website"],
		changes: [
			"Edit a book's title, author, description, language, and notes from the detail page or a long press in the library",
			"Set a book to Want to read, Reading, Finished, or Dropped. Left alone, the status follows your progress as before",
			"Rate books from half a star to five, and filter or sort the library by rating",
			"Add tags to books and filter the library by them",
			"Search the library by title or author",
			"Imports now open a confirm sheet so you can fix the title and add metadata before the book lands",
			"Import a whole folder at once, then pick what to keep from a list of everything found",
			"Long press a book and pick Select to act on several at once: delete, set status, or edit tags",
			"Book metadata syncs across devices and shows on your website profile",
		],
	},
	{
		date: "2026-07-30",
		title: "Reading stats, rebuilt",
		tags: ["App"],
		changes: [
			"The streak heatmap is now a month calendar you can page through, with connected days so a streak reads as one run",
			"Stats gained a Records section, and the book detail page now shows time read, your chapter list, and a jump to any chapter",
			"Skipping ahead in a book no longer counts as reading time, so your average speed stays accurate",
		],
	},
	{
		date: "2026-07-28",
		title: "Much lighter syncing",
		tags: ["App", "Website"],
		changes: [
			"Syncing while you read now uses up to 500x less mobile data. The bigger your library, the bigger the difference",
			"Reading stats sync as they happen instead of sending your whole history every time",
			"Noticeably less battery drain on long reading sessions",
		],
	},
	{
		date: "2026-06-25",
		title: "Chapter title fallback",
		tags: ["App"],
		changes: ["Fixed an issue where the chapter titles where not shown"],
	},
	{
		date: "2026-06-08",
		title: "Library layout memory and save warnings",
		tags: ["App"],
		changes: [
			"The library now remembers your chosen layout (grid or list) and sort order between sessions",
			"More reliable saving of your reading position when you leave a book or background the app",
			"If your reading progress can't be saved on your device, the app now warns you instead of failing silently",
			"New Settings → Privacy toggle to opt out of anonymous diagnostics (on by default, no account or personal data)",
		],
	},
	{
		date: "2026-06-07",
		title: "Large book imports and cover fixes",
		tags: ["App"],
		changes: [
			"Large EPUBs (over 50 MB) now import reliably instead of freezing or crashing the app",
			"Very large books are kept on the device that imported them and clearly marked as local only, since they're too big to sync to the cloud",
			"Book cover thumbnails now load for many more EPUBs, including files that previously showed a blank placeholder",
		],
	},
	{
		date: "2026-06-02",
		title: "Reader links and resume reliability",
		tags: ["App"],
		changes: [
			"Hyperlinks in imported articles and EPUBs are now shown and tappable, opening in your browser",
			"Plain URLs written in any book are clickable too",
			"Your reading position is restored more reliably after closing or backgrounding the app",
		],
	},
	{
		date: "2026-05-29",
		title: "RSVP wake lock and sync fixes",
		tags: ["App"],
		changes: [
			"The screen now stays awake while you're reading in RSVP mode",
			"Refreshed app icon and splash screens, including a themed monochrome launcher icon",
			"Logged-out users no longer hit sync errors — server calls are skipped when sync is off",
			"More reliable chapter auto-advance and back-button behavior in serials",
		],
	},
	{
		date: "2026-05-23",
		title: "Redesign, live sync, and rsvpnano firmware",
		tags: ["App", "ESP32"],
		changes: [
			"Refreshed app and reader design",
			"Live bi-directional position sync between the app and your device while you read",
			"More reliable position sync across devices and font sizes (positions are now tracked by word, not byte offset)",
			"rsvpnano firmware integration with an improved BLE transfer pipeline",
			"Improved BLE settings screen with clearer device status and controls",
			"More accurate reading session tracking and a fix for the WPM trend chart",
			"Faster and smoother chapter loading in long serials",
			"Various reader fixes around taps, drag scrubbing, and font sizing",
		],
	},
	{
		date: "2026-05-08",
		title: "Play Store launch",
		tags: ["App"],
		changes: [
			"First public Play Store release",
			"Glossary marker no longer gets stranded at the end of a line while its term wraps to the next",
			'Glossary terms with surrounding punctuation or quotes (e.g. "Problem", Harmony.) are now matched and marked',
			'Adding a glossary entry from a selection like "pause." automatically strips surrounding punctuation',
		],
	},
	{
		date: "2026-05-03",
		title: "Stats polish",
		tags: ["App"],
		changes: [
			"Browse and delete individual reading sessions from the stats page and book detail",
			"Small tweaks to the reading-speed reference line and top-books rank numerals",
		],
	},
	{
		date: "2026-05-01",
		title: "Reading statistics",
		tags: ["App", "Website"],
		changes: [
			"New reading stats page in the library with totals, streak heatmap, top books, and reading personality",
			"Per-book stats card on the book detail page: total time, sessions, last read, and a speed sparkline",
			"Reading speed trends split into three series: RSVP target, RSVP delivered, and natural scroll/page reading, with a 250 WPM reference line",
			"Reading sessions now sync across your devices like the rest of your data",
			"Per-resource sync toggles in Sync settings so you can opt out of syncing highlights, glossary, or reading sessions",
			"Danger zone in Sync settings to bulk-delete highlights, glossary, reading stats, your library, or everything",
			"Reorganised the Settings page so related items are grouped together",
			"Admin page on the website rebuilt with better filtering and bulk actions",
		],
	},
	{
		date: "2026-04-30",
		title: "Feedback, error tracking, and reader polish",
		tags: ["App", "Website"],
		changes: [
			"You can now change the color of the focal letter",
			"Added a public feedback page and API endpoint",
			"Improved SEO and sitemap routing",
			"Integrated GlitchTip error tracking (browser + server)",
			"You can now export highlights from the settings",
			"Keyboard and mouse controls for the web reader",
			"Markdown (.md) import support",
			"Improved sync behavior and web novel scraping reliability",
		],
	},
	{
		date: "2026-04-29",
		title: "Web novels",
		tags: ["App"],
		changes: [
			"Find and read serials from AO3, ScribbleHub, Royal Road, and Wuxiaworld right inside the app",
			"New Web Novels section on the Explore tab with a search across every provider at once",
			"Tap a result for a preview, then add the whole series to your library in one go",
			"Series get their own card in the library with a chapter count badge",
			"Open a series to see the full chapter list and jump back into where you left off",
			"Chapters download lazily when you open them, so adding a 500-chapter series is instant",
			"Finish a chapter and the reader auto-advances to the next one",
			"Re-open a series and it quietly checks for new chapters in the background",
			"You can also paste a series or chapter URL and it figures out the rest",
			"Switch between grid and list view in the library and the explore search results",
			"Sort and filter series the same way you sort books: by title, author, progress, or recent",
			"Explore now shows popular titles per provider when you haven't typed a search yet",
			"Download all pending chapters at once from the series detail page, with live progress and a cancel button",
			"Open the current chapter on the source website straight from the reader overflow menu",
		],
	},
	{
		date: "2026-04-28",
		title: "Glossary",
		tags: ["App"],
		changes: [
			"Keep track of names, places, and ideas with a per-book glossary",
			"Select a word in the reader and tap 'Add to glossary' to save an entry",
			"Each entry gets a colored avatar with initials so they're easy to scan",
			"Words that match an entry are subtly marked in the text. Tap one to open the entry",
			"Contents, Highlights and Glossary now live in one annotations sheet",
			"Toggle the glossary marks in the appearance popover if you'd rather not see them",
			"Choose whether an entry is just for one book or available everywhere",
			"Glossary entries sync across devices, same as highlights",
			"This dialog now shows what's new whenever you open the app after an update",
		],
	},
	{
		date: "2026-04-27",
		title: "Page reader and a few rough edges",
		tags: ["App"],
		changes: [
			"You can now read in pages instead of one long scroll",
			"Switch between page and scroll right from the appearance popover",
			"New app font size setting if the UI feels too small or too big",
			"Importing books got smoother, with clearer toasts when something goes wrong",
			"Really long words no longer get cut off in RSVP mode",
			"Fixed onboarding being hard to scroll on smaller phones",
			"Fixed a case where deleting a book left things in a weird state",
			"Cleaned up how settings sync to the cloud",
		],
	},
	{
		date: "2026-04-23",
		title: "More ways to import: URLs, PDFs, share intent",
		tags: ["App"],
		changes: [
			"Paste any article URL to import it as a cleanly-extracted book",
			"Share any webpage or text to Lesefluss from the Android share sheet",
			"PDF import with metadata, cover from page 1, and chapters from bookmarks",
			"Import HTML files through the file picker",
			"Paste plain text from the clipboard as a new book",
			"Redesigned import picker with clearer source labels and descriptions",
		],
	},
	{
		date: "2026-04-22",
		title: "Reader redesign and onboarding",
		tags: ["App"],
		changes: [
			"Guided onboarding flow: welcome, speed, theme, reader mode, and sync steps",
			"Optional 'Start with a classic' onboarding step — tap public-domain classics to seed your library",
			"Toggle to hide the active-word underline in the scroll reader",
			"RSVP view re-centred so the focal letter sits in the middle again",
			"Rebuilt RSVP reader with cleaner controls and smoother transitions",
			"Live RSVP preview in the settings screen",
			"Refined sepia theme with better contrast across the app",
			"Fixed RSVP focal letter x-offset setting",
		],
	},
	{
		date: "2026-04-21",
		title: "Play Store beta and polish",
		tags: ["App", "Website"],
		changes: [
			"Google Play Store listing link on the download page",
			"Smoother closed-beta request flow",
			"Session handling fixes and formatting polish",
			"Privacy policy updates",
		],
	},
	{
		date: "2026-04-20",
		title: "OAuth, mobile login and APK releases",
		tags: ["App", "Website"],
		changes: [
			"Google and Discord OAuth sign-in",
			"Email verification for new accounts",
			"Mobile login with deep-link callback back into the app",
			"BLE toggle in device settings to disable Bluetooth scanning",
			"Automated APK release pipeline with signed builds",
			"New download page and website login hint for web-app visitors",
		],
	},
	{
		date: "2026-04-19",
		title: "Explore tab: discover public-domain books",
		tags: ["App", "Website"],
		changes: [
			"Browse thousands of free books from Project Gutenberg and Standard Ebooks",
			"Landing page with featured, classics, most-read, and random shelves",
			"Rotating featured hero with manual navigation",
			"Genre filtering across 8 curated categories",
			"Full-text search with typo tolerance and language filter",
			"Classic page-number pagination with auto scroll-to-top",
			"One-tap download to import a book into your library",
			"Polished book detail pages with source badge and descriptions",
			"Smooth cover loading with skeleton shimmer and async decoding",
		],
	},
	{
		date: "2026-04-18",
		title: "Profile, admin and analytics",
		tags: ["Website"],
		changes: [
			"Public profile page with reading stats, library, and highlights",
			"Account page for password management and danger zone",
			"Admin dashboard for user and book management",
			"Web app highlighting support",
			"Analytics integration and SEO hardening (CSP, security headers)",
			"App icon and OG image",
		],
	},
	{
		date: "2026-04-15",
		title: "Web app and cloud sync",
		tags: ["App", "Website"],
		changes: [
			"Web app live at lesefluss.app/app - full reader in the browser",
			"Cloud sync: books, settings, and highlights backed up automatically",
			"Desktop sidebar navigation for the web version",
			"Privacy policy, Terms of Service, and Imprint pages",
		],
	},
	{
		date: "2026-04-13",
		title: "In-app RSVP reader, highlights and library",
		tags: ["App"],
		changes: [
			"Full RSVP reader in the mobile app (software parity with ESP32)",
			"Reading themes: dark, sepia, light",
			"Progress bar with tap and drag scrubbing",
			"Highlight and annotate text with color swatches",
			"Dictionary lookup via tap on any word",
			"Library sorting and filtering (title, author, progress, date)",
			"Reading time estimation",
		],
	},
	{
		date: "2026-04-08",
		title: "AMOLED display and device polish",
		tags: ["ESP32", "App"],
		changes: [
			"AMOLED (RM67162) display support alongside ST7789",
			"Encoder scrubbing mode: rotate to step through words",
			"Keep display on during book transfer",
			"Fixed BLE window-size issue on AMOLED boards",
			"Transfer wake: display activates automatically during upload",
		],
	},
	{
		date: "2026-04-03",
		title: "ESP32 deep sleep and brightness",
		tags: ["ESP32"],
		changes: [
			"Deep sleep with configurable idle timeout - weeks of battery life",
			"Brightness control (10–100 %) synced from the app",
			"Dark / inverse mode support on device",
			"ESP32 firmware simplified and restructured; WiFi removed",
			"Improved BLE connection stability",
		],
	},
	{
		date: "2026-03-26",
		title: "Initial release",
		tags: ["App", "ESP32"],
		changes: [
			"Core RSVP reader on ESP32 with focal letter (ORP) positioning",
			"Companion mobile app: settings sync over BLE",
			"EPUB and TXT book import",
			"Chunked BLE book transfer to device",
			"Bidirectional position sync between device and app",
			"Library with metadata and cover extraction",
			"Auto-connect to last paired device",
		],
	},
];
