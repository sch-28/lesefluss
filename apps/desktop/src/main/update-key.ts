// The public half of the update-signing keypair (raw 32 bytes, base64); CI signs each
// AppImage with the private half, the UPDATE_SIGNING_KEY secret. Empty: no key is set
// up yet, and every AppImage update is refused (apps/desktop/CLAUDE.md, The update signing key).
export const UPDATE_PUBLIC_KEY_B64 = "";

/** The GitHub repo whose releases are the update feed; electron-builder.yml publishes there. */
export const RELEASES_REPO = "sch-28/lesefluss";
