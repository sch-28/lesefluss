// CI, before a release: node scripts/verify-appimage.mjs <version> <file>...
// Fails unless each <file>.sig verifies for <version> under the key baked into
// src/main/update-key.ts, so a release never ships an AppImage the installed apps refuse.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileDigest, isDigestSigned, publicKeyFromBase64 } from "./update-signing.mjs";

const [version, ...files] = process.argv.slice(2);
if (!version || files.length === 0) {
	console.error("verify-appimage: usage: verify-appimage.mjs <version> <file>...");
	process.exit(1);
}
const keySource = await readFile(
	path.join(import.meta.dirname, "..", "src", "main", "update-key.ts"),
	"utf8",
);
let publicKey;
try {
	publicKey = publicKeyFromBase64(/UPDATE_PUBLIC_KEY_B64 = "([^"]*)"/.exec(keySource)?.[1] ?? "");
} catch (err) {
	console.error(`verify-appimage: src/main/update-key.ts: ${err.message}`);
	process.exit(1);
}
for (const file of files) {
	const signature = await readFile(`${file}.sig`, "utf8");
	if (!isDigestSigned(version, await fileDigest(file), signature, publicKey)) {
		console.error(
			`verify-appimage: ${file}.sig does not verify for ${version} under the baked key`,
		);
		process.exit(1);
	}
	console.log(`verified ${file}`);
}
