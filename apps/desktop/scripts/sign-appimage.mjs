// CI: UPDATE_SIGNING_KEY=<base64> node scripts/sign-appimage.mjs <version> <file>...
// Writes <file>.sig beside each file, signed for <version> (scripts/update-signing.mjs).
import { writeFile } from "node:fs/promises";
import { fileDigest, privateKeyFromBase64, signDigest } from "./update-signing.mjs";

const [version, ...files] = process.argv.slice(2);
if (!version || files.length === 0) {
	console.error("sign-appimage: usage: sign-appimage.mjs <version> <file>...");
	process.exit(1);
}
let privateKey;
try {
	privateKey = privateKeyFromBase64(process.env.UPDATE_SIGNING_KEY ?? "");
} catch (err) {
	console.error(`sign-appimage: UPDATE_SIGNING_KEY: ${err.message}`);
	process.exit(1);
}
for (const file of files) {
	await writeFile(`${file}.sig`, `${signDigest(version, await fileDigest(file), privateKey)}\n`);
	console.log(`signed ${file} -> ${file}.sig`);
}
