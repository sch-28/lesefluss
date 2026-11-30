import { describe, expect, it, vi } from "vitest";
import { createNavigateEmitter } from "../navigate-emitter";

describe("navigate emitter", () => {
	it("notifies user-intent saves only, until unsubscribed", () => {
		const emitter = createNavigateEmitter();
		const seen: [number, string][] = [];
		const off = emitter.subscribe((word, source) => seen.push([word, source]));

		for (const source of [
			"settle",
			"jump",
			"word-tap",
			"scrub",
			"browse",
			"rsvp",
			"rsvp-exit",
			"read-aloud",
		] as const) {
			emitter.emit(1, source);
		}
		for (const source of ["recovered", "kept-local", "adopted", "unmount", "pagehide"] as const) {
			emitter.emit(2, source);
		}
		off();
		emitter.emit(3, "settle");

		expect(seen.map(([, s]) => s)).toEqual([
			"settle",
			"jump",
			"word-tap",
			"scrub",
			"browse",
			"rsvp",
			"rsvp-exit",
			"read-aloud",
		]);
		expect(seen.every(([w]) => w === 1)).toBe(true);
	});

	it("keeps the save path going when a listener throws", () => {
		const emitter = createNavigateEmitter();
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		const after = vi.fn();
		emitter.subscribe(() => {
			throw new Error("boom");
		});
		emitter.subscribe(after);

		expect(() => emitter.emit(9, "settle")).not.toThrow();
		expect(after).toHaveBeenCalledWith(9, "settle");
		error.mockRestore();
	});
});
