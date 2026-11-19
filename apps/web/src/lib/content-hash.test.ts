// @vitest-environment node
import { revisionContentHash } from "@lesefluss/core";
import { expect, test } from "vitest";
import { nativeRevisionContentHash } from "./book-revisions";

const ALPHABET = ["a", " ", "é", "中", "😀", "\0", "\n", "\ud800", "\udc00", "Ж"];

test("the server's native content hash is the shared one for any text and length", () => {
	let seed = 7;
	const next = () => {
		seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
		return seed >>> 16;
	};
	for (let length = 0; length < 300; length++) {
		const text = Array.from({ length }, () => ALPHABET[next() % ALPHABET.length]).join("");
		const version = (length % 3) + 1;
		const expected = nativeRevisionContentHash(text, version);
		expect(revisionContentHash(text, version)).toBe(expected);
	}
});
