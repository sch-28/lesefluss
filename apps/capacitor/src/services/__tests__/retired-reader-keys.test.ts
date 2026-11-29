import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearRetiredReaderKeys } from "../retired-reader-keys";

beforeEach(() => {
	localStorage.clear();
});

describe("clearRetiredReaderKeys (LESE-302.6)", () => {
	it("removes the labs switch, every per-book reader choice and the remote flag, and nothing else", () => {
		localStorage.setItem("lesefluss:labs-new-reader", "1");
		localStorage.setItem("lesefluss:labs-unlocked", "1");
		localStorage.setItem("lesefluss:reader-flags", "{}");
		for (const id of ["a", "b", "c"])
			localStorage.setItem(`lesefluss:reader-choice:${id}`, "legacy");
		localStorage.setItem("lesefluss:reader-view:a", '{"view":"text"}');
		localStorage.setItem("lesefluss:pending-position:a", "12");
		clearRetiredReaderKeys();
		const left = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).sort();
		expect(left).toEqual(["lesefluss:pending-position:a", "lesefluss:reader-view:a"]);
		expect(localStorage.getItem("lesefluss:pending-position:a")).toBe("12");
	});

	it("does nothing when storage refuses access", () => {
		const denied = vi.fn(() => {
			throw new Error("denied");
		});
		vi.stubGlobal("localStorage", {
			get length() {
				return denied();
			},
			key: denied,
			removeItem: denied,
		});
		try {
			expect(() => clearRetiredReaderKeys()).not.toThrow();
			expect(denied).toHaveBeenCalled();
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

const srcDir = resolve(__dirname, "../..");
const sourceFiles = (dir: string): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(path);
		return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
	});

describe("the app after the flip (LESE-302.6)", () => {
	it("clears the retired keys from the app root at start", () => {
		expect(readFileSync(join(srcDir, "routes/__root.tsx"), "utf8")).toMatch(
			/\n\t\tclearRetiredReaderKeys\(\);\n\t\}, \[\]\);/,
		);
	});

	it("never asks the server for reader flags, and reads no retired key", () => {
		const offenders = sourceFiles(srcDir)
			.filter((file) => !file.endsWith("retired-reader-keys.ts"))
			.filter((file) =>
				/api\/reader-flags|lesefluss:(reader-flags|reader-choice|labs-new-reader|labs-unlocked)/.test(
					readFileSync(file, "utf8"),
				),
			)
			.map((file) => relative(srcDir, file));
		expect(offenders).toEqual([]);
	});
});
