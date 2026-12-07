// Checks the S3_* (or R2_*) bucket for every feature the server's object store
// uses and prints yes/no per feature. Prints no env value and no response body.
//
//   S3_ENDPOINT=... S3_REGION=... S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=... \
//     node --experimental-strip-types --no-warnings apps/web/scripts/s3-probe.mjs [--origin https://lesefluss.app]
//
// Exit code 0 when every feature works, 1 when one does not, 2 on a config problem.
import { presignUrl } from "../src/lib/blobs/sigv4.ts";
import { objectUrl, s3ConfigFromEnv } from "../src/lib/storage/s3-config.ts";
import { checksumsAdvice, runProbe } from "../src/lib/storage/s3-probe.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--origin");
const origin = at >= 0 ? args[at + 1] : null;
if (at >= 0 && !/^https?:\/\/[^/]+$/.test(origin ?? "")) {
	console.error("--origin wants an origin such as https://lesefluss.app");
	process.exit(2);
}

const { config, problem } = s3ConfigFromEnv(process.env);
if (!config) {
	console.error(problem ?? "No S3_* (or R2_*) env set.");
	process.exit(2);
}

const results = await runProbe({ config, presign: presignUrl, objectUrl, fetch, origin });
for (const { feature, ok, note } of results) {
	console.log(`${ok ? "yes" : "no "}  ${feature}${note ? `  (${note})` : ""}`);
}
const advice = checksumsAdvice(results);
console.log(
	advice
		? `S3_CHECKSUMS to use: ${advice}`
		: "This bucket cannot hold synced original files (multipart upload fails).",
);
process.exit(results.every((r) => r.ok) ? 0 : 1);
