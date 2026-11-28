// Reads Electron's fuse wire from a binary: the sentinel, a version byte, a length
// byte, then one byte per fuse ("0" off, "1" on, "r" removed). Order as in @electron/fuses.
const SENTINEL = Buffer.from("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX");

export const FUSES = [
	"runAsNode",
	"enableCookieEncryption",
	"enableNodeOptionsEnvironmentVariable",
	"enableNodeCliInspectArguments",
	"enableEmbeddedAsarIntegrityValidation",
	"onlyLoadAppFromAsar",
	"loadBrowserProcessSpecificV8Snapshot",
	"grantFileProtocolExtraPrivileges",
];

/** Fuse name to "on", "off" or "removed"; null when the binary has no fuse wire. */
export function readFuses(binary) {
	const at = binary.indexOf(SENTINEL);
	if (at < 0) return null;
	const length = binary[at + SENTINEL.length + 1];
	const start = at + SENTINEL.length + 2;
	const fuses = {};
	for (let i = 0; i < Math.min(length, FUSES.length); i++) {
		const byte = String.fromCharCode(binary[start + i]);
		fuses[FUSES[i]] = byte === "1" ? "on" : byte === "0" ? "off" : "removed";
	}
	return fuses;
}

/** The hardened fuses electron-builder.yml asks for; each must read as set. */
export const EXPECTED = {
	runAsNode: "off",
	enableCookieEncryption: "on",
	enableNodeOptionsEnvironmentVariable: "off",
	enableNodeCliInspectArguments: "off",
	enableEmbeddedAsarIntegrityValidation: "on",
	onlyLoadAppFromAsar: "on",
};

export function fuseMismatches(fuses) {
	if (!fuses) return ["the binary has no fuse wire"];
	return Object.entries(EXPECTED)
		.filter(([name, want]) => fuses[name] !== want)
		.map(([name, want]) => `${name} is ${fuses[name] ?? "missing"}, expected ${want}`);
}
