import { afterEach, describe, expect, it, vi } from "vitest";
import { createGraceRegistry, disposeReleasedNow, RELEASE_GRACE_MS } from "../grace-registry";

afterEach(() => {
	vi.useRealTimers();
});

describe("grace registry", () => {
	it("hands a remount within the grace period the same value, and disposes it after", () => {
		vi.useFakeTimers();
		const dispose = vi.fn();
		const registry = createGraceRegistry<{ n: number }>(dispose);
		let n = 0;
		const create = vi.fn(() => ({ n: ++n }));
		const first = registry.acquire("k1", create);
		first.release();
		vi.advanceTimersByTime(RELEASE_GRACE_MS - 1);
		const second = registry.acquire("k1", create);
		expect(second.value).toBe(first.value);
		expect(create).toHaveBeenCalledTimes(1);

		first.release();
		vi.advanceTimersByTime(RELEASE_GRACE_MS * 2);
		expect(registry.peek("k1")).toBe(second.value);
		expect(dispose).not.toHaveBeenCalled();

		second.release();
		vi.advanceTimersByTime(RELEASE_GRACE_MS);
		expect(registry.peek("k1")).toBeUndefined();
		expect(dispose).toHaveBeenCalledWith(first.value);
		expect(registry.acquire("k1", create).value).not.toBe(first.value);
	});

	it("disposes what waits out its grace period at once on teardown, and nothing still held (LESE-336)", () => {
		vi.useFakeTimers();
		const dispose = vi.fn();
		const registry = createGraceRegistry<string>(dispose);
		registry.acquire("released", () => "a").release();
		registry.acquire("held", () => "b");
		const remounted = registry.acquire("remounted", () => "c");
		remounted.release();
		registry.acquire("remounted", () => "c");
		disposeReleasedNow();
		expect(dispose.mock.calls).toEqual([["a"]]);
		vi.advanceTimersByTime(RELEASE_GRACE_MS * 2);
		expect(dispose).toHaveBeenCalledTimes(1);
	});
});
