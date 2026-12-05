# Deep links

How `https://lesefluss.app/...` links open inside the Android app, and how to add a new one.

## Claimed paths

| Path | Opens | Since |
|------|-------|-------|
| `/invite/<token>` | `/tabs/social/invite/<token>` (invite confirmation) | 1.6 |
| `/auth/app-callback` | the app's sign-in hand-over (exact path, see below) | 3.1 |
| `/pair#<sid>.<secret>` | Settings → Your storage, Connect another device, with the code filled in (exact path, see below) | 3.1 |

Nothing else is claimed. `/`, `/app/...` and every other website path keep opening in the
browser, including the web build under `/app`.

A link never grants access to anything by itself (ADR-0004): at most it takes a signed-in user
to something that already belongs to them, or to a confirmation screen where they act.

## Moving parts

- **Parser**: `apps/capacitor/src/services/deep-links/parse.ts`. Pure function from URL to
  in-app destination. Rejects other origins and schemes, validates the token shape, and returns
  `unknown-claimed` for a claimed prefix this build does not understand (opened in the in-app
  browser so the user is not bounced back into the app).
- **Listener**: `use-deep-links.ts`, mounted once in `routes/__root.tsx`, native only. Handles
  warm starts (`appUrlOpen`) and cold starts (`App.getLaunchUrl()`), deduped by URL. It ignores
  the sign-in callback; the auth callback listener in `sync-context.tsx` owns it.
- **Pending link**: `pending-link.ts`. When onboarding is not finished or the user is signed out,
  the destination is stored in Preferences (latest only, 24 h) and replayed after onboarding,
  after sign-in (Social tab mount) or after the handle claim. Cleared on sign-out and account
  switch through `clearAccountScopedState()`.
- **History**: a cold start has no history, so the listener navigates to `/tabs/social` first and
  then pushes the destination, so back does not exit the app.
- **Android**: the `autoVerify` intent filter in `AndroidManifest.xml` lists one `pathPrefix` per
  claimed path (the sign-in callback is an exact `path`). `ShareIntentPlugin` only treats `file`/`content` URIs as imports, so an App Link
  is never mistaken for an "Open with" file.
- **Website**: `apps/web/src/routes/[.]well-known/assetlinks[.]json.ts` (the bracket escape keeps the router generator from skipping the dot-directory) serves the Digital Asset
  Links statement. Every claimed path also has a website page (`/invite/<token>` is
  `routes/invite/$token.tsx`), because older app builds and other platforms open the link in
  the browser.
- **Hand-off from the website**: on Android the invite page offers "Open in Lesefluss", an
  `intent://` URL built by `appInviteIntentUrl` (`apps/web/src/lib/store-links.ts`). It names the
  package, so it opens the app even when App Link verification failed, and falls back to the Play
  Store when the app is missing. It is a button only, never an automatic redirect: without the app
  that would yank web-only users to the Play Store.

## Adding a claimed path

(The sign-in callback below is the exception: it never goes through the parser or `PendingLink`.)

1. Ship the website page for the path first, in a release before the app claims it.
2. Add the destination to `parseDeepLink` and a test in `__tests__/parse.test.ts`.
3. Extend `PendingLink` if the destination must survive onboarding or sign-in.
4. Add a `<data android:pathPrefix="..."/>` line to the `autoVerify` intent filter. Never claim
   `/` or `/app/`.
5. If the website page should hand off to the app, add an intent builder next to
   `appInviteIntentUrl`.
6. Update the table above.

## Connect another device (`/pair`)

The QR code of Connect another device (LESE-364) is `https://lesefluss.app/pair#<sid>.<secret>`.
The secret is in the fragment, so no server ever receives it, and it is never a `PendingLink`,
never stored, logged or sent to telemetry: a pair code lives for 5 minutes and is useless later.

- **App**: `parseDeepLink` returns `{kind: "pair", code}` for the exact path only; the handler puts
  the code into the in-memory slot of `services/pairing/pending-code.ts` and opens Your storage,
  which takes it once. Before onboarding is finished, or with a cut-off code, it says so in a
  toast and keeps nothing; signed out, the dialog says to sign in first.
- **Website**: `routes/pair.tsx` strips the fragment from the address bar at once (`__root`'s
  secret-fragment list keeps it out of analytics), then offers "Open in Lesefluss". The intent
  URL from `appPairIntentUrl` cannot carry a fragment, so the code rides in the `code` extra;
  `PairIntent.java` checks it and puts it back into the fragment before Capacitor sees the
  intent. Signed out, the page says to sign in in the app first.
- **Desktop**: no `/pair` link; the code is typed or pasted.

## Sign-in hand-over (`/auth/app-callback`)

The app signs in through the browser (`services/sync/browser-sign-in.ts`): it opens
`/auth/mobile-callback` with a state nonce and a PKCE challenge, the website signs the user in and
hands back a single-use code that only the app's verifier redeems (LESE-249). Since 3.1 (LESE-272)
the code comes back on the App Link `https://lesefluss.app/auth/app-callback#code=…&state=…`, not on
the `lesefluss://` scheme, which any installed app can register.

- **Code in the fragment**, never the query, so it reaches no server log or analytics script if the
  link opens in a browser. The root route leaves umami off the page and sets `data-exclude-hash`;
  browser Sentry drops URL fragments.
- **Auth Tab** (`AuthTabPlugin.java`, androidx.browser 1.9): the browser returns the https redirect
  to the app only after it verified the host through `assetlinks.json`, and a same-host redirect
  cannot stay in the tab. When the browser could not verify it (a build signed with a key the file
  does not list), the app restarts the sign-in in a Custom Tab for the rest of the run.
- **Custom Tab fallback** (browsers without Auth Tab): the App Link may open the app; if the browser
  keeps the link, the page `routes/auth/app-callback.tsx` offers "Open Lesefluss", an `intent://` URL
  with `package=app.lesefluss` (`appAuthCallbackIntentUrl`) carrying the params in its query. One
  tap is the accepted cost (LESE-272 c-2). The page moves the fragment into that link and clears it
  from the tab's URL at once, so the app that opened the tab cannot read the code back from it.
- **Matching** (`authCallbackParams` in `services/app-variant.ts`): the exact origin and path, so
  `lesefluss.app.evil.com` and `/auth/app-callbackx` are refused; `lesefluss://` is refused.
- **Released 2.2 app**: sends no challenge and still gets `lesefluss://auth-callback?token=…` while
  `LESEFLUSS_LEGACY_MOBILE_TOKEN` is not `off` (LESE-249 d-1).
- **Dev build**: keeps `lesefluss-dev://auth-callback` in `android/app/src/dev/AndroidManifest.xml`,
  accepted only by a server with `LESEFLUSS_ALLOW_DEV_APP=true` (LESE-272 c-1).
- **Deploy order**: the website with `/auth/app-callback` ships before an app build that claims it.

Test on a device or emulator. A debug-signed build is not in `assetlinks.json`, so approve the
host by hand (a Play-signed build verifies on its own once the website is deployed):

```sh
adb shell pm set-app-links --package app.lesefluss 2 lesefluss.app
adb shell pm get-app-links app.lesefluss
adb shell am start -W -a android.intent.action.VIEW -d "https://lesefluss.app/auth/app-callback#code=x&state=y"
```

## Device link sign-in (`/link`)

Not an App Link; a website page that signs in *another* device. For e-readers whose browser
cannot render the site (Boox NeoBrowser), and for any device without a usable browser.

Flow, using better-auth's `deviceAuthorization` plugin (RFC 8628) configured in
`apps/web/src/lib/auth.ts`:

1. The app (`services/sync/device-sign-in.ts`) posts to `/api/auth/device/code` as client
   `lesefluss-app` and gets a `device_code` (40 random characters, kept in memory, never shown)
   and a `user_code` (8 characters from an alphabet without 0/O/1/I, shown as `ABCD-2345` and
   as a QR of `https://lesefluss.app/link?user_code=ABCD2345`).
2. The user opens that link on a phone or types the code at `/link` on any browser. Signed out,
   the page sends them through `/login?redirect=/link?user_code=…`. Signed in, it names the
   account and offers Approve or Deny (`routes/link/index.tsx` → `lib/device-link.ts` →
   `auth.api.deviceApprove` / `deviceDeny`, which require a session).
3. The app polls `/api/auth/device/token` every 3 s (`components/sync/use-device-sign-in.ts`),
   pausing in the background or offline. On approval the server mints a session, deletes the
   code row and returns the session token; the app finishes through the same
   `completeLogin` as the deep-link sign-in.

Security properties:

- A code lives 10 minutes and is deleted on redemption, denial or expiry: it works at most once.
- Only the app instance that requested the code holds the `device_code`, so approving a code
  can never sign in anyone else's device, even if the `user_code` was guessed or shoulder-read.
- Approve and deny need a signed-in session; the page shows which account is about to be used.
- Direct hits on `/device/code`, `/device/token`, `/device/approve`, `/device/deny` and `/device`
  are rate-limited per IP (`rateLimit.customRules`), and polling faster than the interval is
  refused (`slow_down`). The website page calls `auth.api` server-side, which bypasses that
  limiter, so `lib/device-link.ts` limits decisions per IP itself.
- Device-code phishing (a stranger requests a code and sends the victim the link) is the
  flow's inherent risk: the page names the account and, directly above the Approve button,
  warns to sign in only a device in front of you and never a code or link someone sent you.
  One press approves, as in GitHub's device flow; Approve stays off until the code is pending.

`/link/` could later be claimed as an App Link so a phone with Lesefluss installed confirms
inside the app with its bearer session (parser destination, `PendingLink` variant, manifest
`pathPrefix`, and an in-app confirm screen calling `/api/auth/device/approve` through
`authedFetch`). Not done yet; the website handles every phone today.

## Signing key fingerprints

`assetlinks.json` must list the SHA-256 of every certificate the app is signed with:

- **Local release keystore** (sideloaded APKs from `pnpm build:apk`): the file at `KEYSTORE_PATH`
  in `apps/capacitor/.env.deploy`. Read it with
  `keytool -list -v -keystore release.keystore -storepass "$KEYSTORE_PASSWORD"` and copy the
  `SHA256:` line. It is hard-coded in the route.
- **Play App Signing key** (Play installs): Play Console → Test and release → Setup → App
  signing → "App signing key certificate" → SHA-256. Set it as the `PLAY_APP_SIGNING_SHA256`
  environment variable on the web server (Coolify); the route appends it when present.

Verify on a device after installing a release build and waiting for the verifier
(or `adb shell pm verify-app-links --re-verify app.lesefluss`):

```sh
adb shell pm get-app-links app.lesefluss        # lesefluss.app: verified
adb shell am start -W -a android.intent.action.VIEW -d "https://lesefluss.app/invite/test"
curl -sI https://lesefluss.app/.well-known/assetlinks.json | grep -i content-type   # application/json, no redirect
```
