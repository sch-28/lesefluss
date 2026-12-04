// The public half of the update-signing keypair (raw 32 bytes, base64); CI signs each
// AppImage with the private half, the UPDATE_SIGNING_KEY secret (apps/desktop/CLAUDE.md,
// The update signing key). Changing it strands every installed AppImage on its version.
export const UPDATE_PUBLIC_KEY_B64 = "gi5fkr4NmNLxdhkkkq6UwBs0c3aKFWhqKU6xzoEjcL0=";

/** The GitHub repo whose releases are the update feed; electron-builder.yml publishes there. */
export const RELEASES_REPO = "sch-28/lesefluss";
