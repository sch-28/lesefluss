import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { fuseMismatches, readFuses } from "../../scripts/fuse-wire.mjs";

function binaryWith(fuseBytes: string): Buffer {
	return Buffer.concat([
		Buffer.from("\u0000ELF...code..."),
		Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"),
		Buffer.from([1, fuseBytes.length]),
		Buffer.from(fuseBytes),
		Buffer.from("...more code"),
	]);
}

describe("fuse wire", () => {
	it("passes the hardened fuses electron-builder.yml sets", () => {
		const fuses = readFuses(binaryWith("01001101"));
		expect(fuses).toMatchObject({ runAsNode: "off", onlyLoadAppFromAsar: "on" });
		expect(fuseMismatches(fuses)).toEqual([]);
	});

	it("fails Electron's defaults, which let the binary run as Node", () => {
		expect(fuseMismatches(readFuses(binaryWith("10110001")))).toEqual([
			"runAsNode is on, expected off",
			"enableCookieEncryption is off, expected on",
			"enableNodeOptionsEnvironmentVariable is on, expected off",
			"enableNodeCliInspectArguments is on, expected off",
			"enableEmbeddedAsarIntegrityValidation is off, expected on",
			"onlyLoadAppFromAsar is off, expected on",
		]);
	});

	it("reads the fuses in the order the installed Electron binary has them", () => {
		const electronBinary = createRequire(import.meta.url)("electron") as string;
		expect(readFuses(readFileSync(electronBinary))).toEqual({
			runAsNode: "on",
			enableCookieEncryption: "off",
			enableNodeOptionsEnvironmentVariable: "on",
			enableNodeCliInspectArguments: "on",
			enableEmbeddedAsarIntegrityValidation: "off",
			onlyLoadAppFromAsar: "off",
			loadBrowserProcessSpecificV8Snapshot: "off",
			grantFileProtocolExtraPrivileges: "on",
		});
	});

	it("fails a binary without a fuse wire, or with a fuse removed", () => {
		expect(fuseMismatches(readFuses(Buffer.from("no wire here")))).toEqual([
			"the binary has no fuse wire",
		]);
		expect(fuseMismatches(readFuses(binaryWith("r1001101")))).toEqual([
			"runAsNode is removed, expected off",
		]);
	});
});
