# Desktop device checklist

Run by hand on real machines before a desktop release, with the packaged build from the release CI (AppImage, deb, NSIS installer), never a dev run. The e2e suite (`pnpm --dir apps/desktop e2e`) covers what runs headless; this list is what it cannot reach.

**Status: NOT RUN.** No line below has been checked on a device yet (LESE-126.10). Mark each line with the date, the machine and the result when it runs.

## Every Linux desktop

For each of KDE Plasma on Wayland, GNOME on Wayland, Hyprland, and X11 with i3:

- [ ] NOT RUN · The AppImage starts after `chmod +x`. On a system without libfuse2 it fails with the FUSE message, and `--appimage-extract-and-run` still works.
- [ ] NOT RUN · The deb installs with `sudo apt install ./lesefluss_<v>_amd64.deb` (Debian/Ubuntu machines only), shows in the app menu with its icon, and removes cleanly.
- [ ] NOT RUN · Drag regions: the title bar moves the window; buttons, tabs and inputs in it stay clickable; a double-click maximises where the desktop does that.
- [ ] NOT RUN · Resize from every edge and corner, maximise, and snap to half and quarter (Hyprland: tile and float). The library, the reader and Settings reflow with no clipped bars.
- [ ] NOT RUN · System title bar on and off in Settings > Desktop, after a restart.
- [ ] NOT RUN · Tray: the icon shows (GNOME only with the AppIndicator extension; Hyprland and i3 only with a bar that hosts one). Show/Hide, Continue "<book>", Settings and Quit work. Without a tray host, Run in background is off and greyed out, and closing the window quits.
- [ ] NOT RUN · Global shortcut: set one in Settings > Desktop. On KDE and GNOME Wayland the GlobalShortcuts portal asks once and the shortcut then shows and hides the window. A shortcut another app holds shows as taken. On Hyprland, Settings shows the `bind = …, exec, lesefluss --toggle` line, and that line works.
- [ ] NOT RUN · Start on login: the app starts hidden in the tray after a new login, and the autostart entry goes away when the switch is off.
- [ ] NOT RUN · Keyring: sign-in keeps the token in GNOME Keyring or KWallet. With the keyring locked or absent, sign-in says to install one and nothing lands in `secrets.json`.
- [ ] NOT RUN · A `lesefluss://` link from the browser reaches the running app (the sign-in return) and starts it when closed.
- [ ] NOT RUN · AppImage update: an older signed AppImage offers the newer release, downloads, checks the signature and restarts into it. The deb only links to the release page.
- [ ] NOT RUN · HiDPI and fractional scaling (125 %, 150 %): text and icons are sharp, nothing is cut off.

## Windows 11

- [ ] NOT RUN · SmartScreen: the unsigned installer shows "Windows protected your PC". More info, then Run anyway, installs for the user without an admin prompt.
- [ ] NOT RUN · Start menu entry, desktop icon, uninstall from Settings > Apps.
- [ ] NOT RUN · Drag regions, Snap Layouts (hover on maximise, Win+arrow), resize from every edge.
- [ ] NOT RUN · Tray in the notification area, including the overflow menu; the global shortcut; start on login.
- [ ] NOT RUN · The sign-in token is kept with DPAPI (`safeStorage`) and survives a restart.
- [ ] NOT RUN · `lesefluss://` links from the browser reach the app.
- [ ] NOT RUN · Update: an older installed version downloads the newer one and installs on Restart.

## Your own storage (any machine)

- [ ] NOT RUN · A real S3 provider (AWS, Backblaze B2 or Cloudflare R2) and a NAS over plain http on the LAN: Test connection, list, import a comic of more than 500 MB, Keep offline.
- [ ] NOT RUN · A real OPDS catalog (Komga or Calibre-Web) with a password.
- [ ] NOT RUN · Android or web only: changing a connection's address without entering the keys again shows it as Not connected here. The desktop app has no Edit for a connection by design (its keys never come back to the page, `KEYS_READ_BACK = !IS_DESKTOP` in `services/connectors/secure-store.ts`), so this line is skipped there.
- [ ] NOT RUN · Connect another device with a phone (LESE-364): the desktop shows the code, the phone scans it; both show the same check word. Send asks in a native dialog that names the check word, Cancel there sends nothing. Received on the desktop, the keys land in the keyring (`connectors.json`), never in the page; each connection is tested and shows its result.
