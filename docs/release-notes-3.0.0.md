# Release notes: 3.0.0

The GitHub release text for v3.0.0 (3.0 and 3.1 ship together as 3.0.0). The release workflow creates the release with generated notes; paste this above them by hand. The Android store text is `play-store-notes-3.0.0.md`.

## A new reader

- Every book in clean typography: headings, footnotes, links, images and tables as the book has them.
- Search hits in the text, and a way back after a jump.
- Copy, keep screen on, system theme, orientation lock, fullscreen and brightness.
- Updated texts keep your place and highlights.
- Back up your whole library to one file, and restore it on any device.

## PDFs and comics as pages

- PDFs, CBZ and fixed-layout EPUB page by page, and CBR in the Android app.
- Zoom, right to left for manga, double pages, and vertical scroll for webtoons.
- Your files stay on your device unless you turn on Sync this file for a book; a synced file opens on your other devices and counts toward your 500 MB.

## Your storage, your collections, reading together

- Read straight from your own S3 bucket or OPDS catalog, and watch its folders for new books.
- Move a connection to another device, or share it with a friend, with a QR code.
- Every collection has its own page, and the reader offers the next book in it.
- Buddy reads, page comments and shared collections work on comics and PDFs.

## Lesefluss for Linux and Windows

Lesefluss now runs on your computer, in its own window:

- **Linux:** an AppImage that updates itself, and a deb for Debian and Ubuntu that does not (the app links to the new release).
  The AppImage needs libfuse2: `sudo apt install libfuse2t64` on Ubuntu 24.04, `libfuse2` on older releases. Make the file executable before the first start.
- **Windows:** an installer for your user only, with no admin rights needed, that updates itself.
  It is not signed, so SmartScreen says "Windows protected your PC". Choose More info, then Run anyway.
- **Signing in:** through your browser, or with Sign in with your phone. The sign-in is kept in your system keyring (GNOME Keyring or KWallet on Linux). Without a keyring the app says so and keeps nothing.
- **Tray and shortcut:** a tray icon with Continue for the book you are reading, an optional shortcut to show and hide the window, and start on login. All of these are in Settings > Desktop.
- **Your own storage:** S3 buckets and OPDS catalogs work without any CORS setup, and your keys stay encrypted on the computer. Comics and PDFs import up to the same size as on Android.
- **Drag and drop:** drop books onto the library or onto a collection.

macOS is not offered yet.

## Files

| File | For |
|---|---|
| `lesefluss-3.0.0.apk` | Android, outside the Play Store |
| `Lesefluss-3.0.0-x86_64.AppImage` | Linux, most distributions |
| `lesefluss_3.0.0_amd64.deb` | Debian, Ubuntu |
| `Lesefluss-Setup-3.0.0.exe` | Windows 10 and 11 |

After the release is up, set `DESKTOP_RELEASE` in `apps/web/src/components/desktop-section.tsx` to `"3.0.0"` so the download page links the files.
