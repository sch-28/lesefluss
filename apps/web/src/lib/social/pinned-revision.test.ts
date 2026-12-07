import { describe, expect, test } from "vitest";
import { viewerRevision } from "./pinned-revision";

describe("viewerRevision", () => {
	test("is the client's revision when it lags the row", () => {
		expect(viewerRevision(3, 1)).toBe(1);
	});

	test("never leads the row, whatever the client states", () => {
		expect(viewerRevision(2, 5)).toBe(2);
	});

	test("is the row's when the client states none", () => {
		expect(viewerRevision(4, undefined)).toBe(4);
	});
});
