import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readPrefs, writePrefs } from "./prefs-file";

let dir = "";
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const fresh = () => {
	dir = mkdtempSync(path.join(os.tmpdir(), "lesefluss-prefs-"));
	return dir;
};

describe("prefs file", () => {
	it("starts empty and keeps every key a write did not name", () => {
		fresh();
		expect(readPrefs(dir)).toEqual({});
		writePrefs(dir, { useSystemTitleBar: true });
		writePrefs(dir, { windowState: { width: 900 } });
		expect(readPrefs(dir)).toEqual({ useSystemTitleBar: true, windowState: { width: 900 } });
		expect(readdirSync(dir)).toEqual(["prefs.json"]);
	});

	it("reads a damaged or foreign file as empty instead of failing the start", () => {
		for (const content of ["{not json", "[1,2]", "null"]) {
			fresh();
			writeFileSync(path.join(dir, "prefs.json"), content);
			expect(readPrefs(dir)).toEqual({});
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
