import { describe, expect, it } from "vitest";
import { followElsewhere, type Op } from "../mark-history";
import type { PageMark } from "../mark-model";

const mark = (id: string, color = "blue") => ({ id, color }) as PageMark;

describe("undo steps after drawings changed on another device (LESE-439.3 ac-4)", () => {
	it("drop out with a deleted drawing, and add or erase a changed one as it now is", () => {
		const both: Op = { kind: "remove", marks: [mark("gone"), mark("changed")] };
		const ops: Op[] = [
			{ kind: "add", marks: [mark("gone")] },
			{ kind: "change", before: mark("gone"), after: mark("gone", "pink") },
			{ kind: "change", before: mark("changed"), after: mark("changed", "pink") },
			{ kind: "change", before: mark("own"), after: mark("own", "pink") },
			both,
		];
		const red = mark("changed", "red");
		expect(followElsewhere(ops, new Set(["gone"]), new Map([["changed", red]]))).toEqual([
			{ kind: "change", before: mark("own"), after: mark("own", "pink") },
			{ kind: "remove", marks: [red] },
		]);
	});
});
