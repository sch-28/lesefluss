import { afterEach, describe, expect, it, vi } from "vitest";
import { shortenBridgeLog, shortened } from "../bridge-log";

type Logged = { logToNative?: (call: unknown) => void; logFromNative?: (result: unknown) => void };
const host = window as unknown as { Capacitor?: Logged };

afterEach(() => {
	delete host.Capacitor;
});

const PIECE = "QUJD".repeat(1024 * 1024);

describe("the bridge log", () => {
	it("never hands the console a call's long payload, and leaves the call itself as it was", () => {
		const toNative = vi.fn();
		host.Capacitor = { logToNative: toNative };
		shortenBridgeLog();
		const call = {
			callbackId: "7",
			pluginId: "Filesystem",
			methodName: "appendFile",
			options: { path: "b.zip", data: PIECE },
		};
		host.Capacitor.logToNative?.(call);

		const logged = toNative.mock.calls[0][0] as typeof call;
		expect(logged).toMatchObject({
			callbackId: "7",
			pluginId: "Filesystem",
			methodName: "appendFile",
			options: { path: "b.zip" },
		});
		expect(logged.options.data.length).toBeLessThan(200);
		expect(logged.options.data).toContain(`(${PIECE.length} chars)`);
		expect(call.options.data).toBe(PIECE);
	});

	it("shortens a result's data the same way", () => {
		const fromNative = vi.fn();
		host.Capacitor = { logFromNative: fromNative };
		shortenBridgeLog();
		host.Capacitor.logFromNative?.({ callbackId: "8", success: true, data: { data: PIECE } });
		expect(JSON.stringify(fromNative.mock.calls[0][0]).length).toBeLessThan(400);
	});

	it("does nothing where there is no bridge log", () => {
		host.Capacitor = {};
		expect(() => shortenBridgeLog()).not.toThrow();
		expect(host.Capacitor).toEqual({});
		delete host.Capacitor;
		expect(() => shortenBridgeLog()).not.toThrow();
	});
});

describe("shortened", () => {
	it("keeps short values and the shape around them", () => {
		expect(shortened({ a: "x", b: [1, true, null], c: { d: "y" } })).toEqual({
			a: "x",
			b: [1, true, null],
			c: { d: "y" },
		});
	});

	it("names bytes by their size and stops at depth", () => {
		expect(shortened({ bytes: new Uint8Array(10) })).toEqual({ bytes: "(10 bytes)" });
		expect(shortened({ a: { b: { c: { d: { e: 1 } } } } })).toEqual({
			a: { b: { c: { d: "{…}" } } },
		});
	});
});
