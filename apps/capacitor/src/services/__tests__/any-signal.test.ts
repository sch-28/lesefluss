import { describe, expect, it } from "vitest";
import { anySignal } from "../authed-fetch";

describe("anySignal on a WebView without AbortSignal.any", () => {
	it("aborts with the reason of the first signal to abort", () => {
		const real = AbortSignal.any;
		Object.defineProperty(AbortSignal, "any", { value: undefined, configurable: true });
		try {
			const a = new AbortController();
			const b = new AbortController();
			const merged = anySignal([a.signal, b.signal]);
			expect(merged.aborted).toBe(false);
			b.abort("second");
			a.abort("first");
			expect(merged.aborted).toBe(true);
			expect(merged.reason).toBe("second");

			const done = new AbortController();
			done.abort("already");
			expect(anySignal([done.signal, a.signal]).reason).toBe("already");
		} finally {
			Object.defineProperty(AbortSignal, "any", { value: real, configurable: true });
		}
	});
});
