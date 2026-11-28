// node scripts/check-fuses.mjs <packaged binary>
// Fails unless the fuses electron-builder.yml asks for are set, and the binary refuses
// to run as plain Node even with ELECTRON_RUN_AS_NODE=1.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fuseMismatches, readFuses } from "./fuse-wire.mjs";

const binary = process.argv[2];
if (!binary) {
	console.error("check-fuses: usage: check-fuses.mjs <packaged binary>");
	process.exit(1);
}

const mismatches = fuseMismatches(readFuses(readFileSync(binary)));
if (mismatches.length > 0) {
	console.error(`check-fuses: ${binary}:\n  ${mismatches.join("\n  ")}`);
	process.exit(1);
}

// A throwaway home: if RunAsNode were on, the app must not start against a real profile.
const home = mkdtempSync(path.join(os.tmpdir(), "lesefluss-fuses-"));
const marker = "LESEFLUSS_RAN_AS_NODE";
try {
	const run = spawnSync(binary, ["-e", `console.log("${marker}")`, "--ozone-platform=headless"], {
		env: {
			PATH: process.env.PATH,
			HOME: home,
			XDG_CONFIG_HOME: home,
			ELECTRON_RUN_AS_NODE: "1",
			LESEFLUSS_E2E: "0",
		},
		encoding: "utf8",
		timeout: 10_000,
	});
	if (`${run.stdout}${run.stderr}`.includes(marker)) {
		console.error("check-fuses: the binary ran as Node with ELECTRON_RUN_AS_NODE=1");
		process.exit(1);
	}
} finally {
	rmSync(home, { recursive: true, force: true });
}
console.log(`check-fuses: ${binary}: fuses set, ELECTRON_RUN_AS_NODE refused`);
