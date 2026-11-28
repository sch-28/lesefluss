// Makes the update-signing keypair, once, on a trusted machine (apps/desktop/CLAUDE.md,
// The update signing key). Both halves are the raw 32 bytes, base64. The private half
// goes only into a new file readable by the owner alone, never to the terminal.
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";

const out = process.argv[2];
if (!out) {
	console.error("gen-update-keypair: usage: gen-update-keypair.mjs <private key file>");
	process.exit(1);
}
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const pub = publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64");
const priv = privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32).toString("base64");

writeFileSync(out, priv, { mode: 0o600, flag: "wx" });
console.log("UPDATE_PUBLIC_KEY_B64 for apps/desktop/src/main/update-key.ts:");
console.log(pub);
console.log(
	`The private half is in ${out}: gh secret set UPDATE_SIGNING_KEY < ${out}, then delete it.`,
);
